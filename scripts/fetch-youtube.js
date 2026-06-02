#!/usr/bin/env node

// YouTube subtitle/metadata collector for knowledge-base.
// Uses yt-dlp to fetch recent video metadata + auto-generated subtitles.
// No video download — text only.
//
// Usage:
//   node scripts/fetch-youtube.js [category]    # fetch one category (default: all)
//   node scripts/fetch-youtube.js list           # list configured channels
//   node scripts/fetch-youtube.js coffee         # fetch coffee channels
//
// Requires: yt-dlp (brew install yt-dlp)

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { atomicWrite, slugify, today, appendToLog, safeJsonParse } = require('./save-digest.js');

const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'raw');
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'sources.json'), 'utf-8'));
const SEEN_FILE = path.join(ROOT, 'state-youtube.json');
const PROXY = 'http://127.0.0.1:1087';
const MAX_VIDEOS_PER_CHANNEL = 3;

function loadSeen() {
  if (fs.existsSync(SEEN_FILE)) {
    return safeJsonParse(fs.readFileSync(SEEN_FILE, 'utf-8'), { ids: {} });
  }
  return { ids: {} };
}

function saveSeen(seen) {
  const cutoff = Date.now() - 60 * 24 * 60 * 60 * 1000; // 60 days
  const pruned = {};
  for (const [id, ts] of Object.entries(seen.ids)) {
    if (ts > cutoff) pruned[id] = ts;
  }
  seen.ids = pruned;
  atomicWrite(SEEN_FILE, JSON.stringify(seen, null, 2));
}

function fetchChannelVideos(channelId, channelName, maxCount) {
  const url = channelId.startsWith('@')
    ? `https://www.youtube.com/${channelId}/videos`
    : `https://www.youtube.com/channel/${channelId}/videos`;
  try {
    const raw = execSync(
      `yt-dlp --proxy "${PROXY}" --flat-playlist --dump-json --playlist-end ${maxCount} "${url}" 2>/dev/null`,
      { encoding: 'utf-8', timeout: 60000, maxBuffer: 10 * 1024 * 1024 }
    );
    const videos = raw.trim().split('\n').filter(Boolean).map(line => {
      const d = safeJsonParse(line, null);
      if (!d) return null;
      return {
        id: d.id,
        title: d.title,
        url: d.url || `https://www.youtube.com/watch?v=${d.id}`,
        duration: d.duration,
        view_count: d.view_count,
        upload_date: d.upload_date,
        channel: channelName
      };
    }).filter(Boolean);
    return { videos, error: null };
  } catch (e) {
    return { videos: [], error: e.message?.slice(0, 200) || 'unknown error' };
  }
}

function fetchSubtitles(videoId) {
  const outDir = path.join(RAW_DIR, 'youtube', today(), 'subs');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, videoId);

  try {
    execSync(
      `yt-dlp --proxy "${PROXY}" --skip-download --write-auto-sub --sub-lang en,zh --sub-format vtt ` +
      `--convert-subs srt -o "${outPath}" "https://www.youtube.com/watch?v=${videoId}" 2>/dev/null`,
      { encoding: 'utf-8', timeout: 30000 }
    );

    // Read the subtitle file(s)
    const srtFiles = fs.readdirSync(path.dirname(outPath)).filter(f => f.startsWith(videoId) && f.endsWith('.srt'));
    const subtitles = {};
    for (const f of srtFiles) {
      const lang = f.match(/\.([a-z]{2})\.srt$/)?.[1] || 'unknown';
      const content = fs.readFileSync(path.join(path.dirname(outPath), f), 'utf-8');
      // Strip SRT timing, keep only text
      subtitles[lang] = content
        .replace(/^\d+\s*$/gm, '')
        .replace(/\d{2}:\d{2}:\d{2},\d{3}\s*-->\s*\d{2}:\d{2}:\d{2},\d{3}/g, '')
        .replace(/<[^>]*>/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }
    return { subtitles, error: null };
  } catch (e) {
    return { subtitles: {}, error: 'no subtitles available' };
  }
}

async function fetchCategory(categoryName) {
  const channels = CONFIG.youtube_channels?.[categoryName];
  if (!channels) {
    console.error(`Category "${categoryName}" not found. Available: ${Object.keys(CONFIG.youtube_channels || {}).join(', ')}`);
    process.exit(1);
  }

  const seen = loadSeen();
  const results = [];
  let totalNew = 0;

  for (const channel of channels) {
    console.error(`  Fetching ${channel.name}...`);
    const { videos, error } = fetchChannelVideos(channel.id, channel.name, MAX_VIDEOS_PER_CHANNEL);

    if (error) {
      console.error(`    ✗ ${channel.name}: ${error}`);
      results.push({ channel: channel.name, videos: [], error });
      continue;
    }

    const newVideos = videos.filter(v => !seen.ids[v.id]);
    const skipped = videos.length - newVideos.length;

    // Fetch subtitles for new videos
    for (const video of newVideos) {
      console.error(`    Subtitles: ${video.title?.slice(0, 50)}...`);
      const { subtitles } = fetchSubtitles(video.id);
      video.subtitles = subtitles;
      video.has_subtitles = Object.keys(subtitles).length > 0;
      seen.ids[video.id] = Date.now();
    }

    totalNew += newVideos.length;
    console.error(`    ✓ ${channel.name}: ${newVideos.length} new, ${skipped} seen`);
    results.push({ channel: channel.name, domain: channel.domain, videos: newVideos });
  }

  // Save raw data
  if (totalNew > 0) {
    const dir = path.join(RAW_DIR, 'youtube', today());
    fs.mkdirSync(dir, { recursive: true });
    const filename = `${slugify(categoryName)}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
    atomicWrite(path.join(dir, filename), JSON.stringify({
      category: categoryName,
      fetchedAt: new Date().toISOString(),
      results: results.filter(r => r.videos.length > 0)
    }, null, 2));
  }

  saveSeen(seen);
  return { category: categoryName, totalNew, channels: results.length };
}

async function fetchAll() {
  const categories = Object.keys(CONFIG.youtube_channels || {});
  const summary = [];
  for (const cat of categories) {
    console.error(`\nFetching YouTube ${cat}...`);
    const result = await fetchCategory(cat);
    summary.push(result);
  }
  return summary;
}

// CLI
(async () => {
  const action = process.argv[2];

  if (action === 'list') {
    const channels = CONFIG.youtube_channels || {};
    for (const [cat, list] of Object.entries(channels)) {
      console.log(`\n${cat}:`);
      for (const c of list) console.log(`  - ${c.name} (${c.lang}) → youtube.com/channel/${c.id}`);
    }
    return;
  }

  if (action && action !== 'all') {
    const result = await fetchCategory(action);
    appendToLog('youtube', `${result.category}: ${result.totalNew} new videos`);
    console.log(JSON.stringify(result));
    return;
  }

  const results = await fetchAll();
  const totalNew = results.reduce((s, r) => s + r.totalNew, 0);
  appendToLog('youtube', `all channels: ${totalNew} new videos across ${results.length} categories`);
  console.log(JSON.stringify({ status: 'ok', totalNew, categories: results }));
})();
