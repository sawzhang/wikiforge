#!/usr/bin/env node

// Twitter Account Discovery: find high-value accounts worth tracking.
// Searches trending keywords via fxtwitter, extracts untracked authors,
// ranks by engagement, and suggests additions to sources.json.
//
// Usage:
//   node scripts/discover-accounts.js scan              # scan all keyword categories
//   node scripts/discover-accounts.js scan ai            # scan AI keywords only
//   node scripts/discover-accounts.js scan coffee        # scan coffee keywords only
//   node scripts/discover-accounts.js suggest            # show top suggestions
//   node scripts/discover-accounts.js add <handle>       # add account to sources.json (interactive)
//   node scripts/discover-accounts.js list               # list current tracked accounts
//
// Uses fxtwitter search API (no auth needed, no rate limit issues)

const fs = require('fs');
const path = require('path');
const https = require('https');
const { atomicWrite, slugify, today, appendToLog, safeJsonParse } = require('./save-digest.js');

const ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config', 'sources.json');
const DISCOVER_FILE = path.join(ROOT, 'state-discover.json');

const DISCOVER_QUERIES = {
  ai: [
    'Claude Code', 'LLM wiki', 'AI agent framework', 'MCP server',
    'vibe coding', 'Claude Opus', 'AI coding tool', 'agentic workflow'
  ],
  coffee: [
    'specialty coffee tech', 'coffee AI', 'smart cafe',
    'Starbucks digital', 'coffee data analytics'
  ],
  investing: [
    'options selling strategy', 'TSLA options', 'quantitative investing'
  ]
};

function loadConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
}

function getTrackedHandles() {
  const config = loadConfig();
  const handles = new Set();
  for (const accounts of Object.values(config.x_accounts || {})) {
    for (const acc of accounts) {
      handles.add(acc.handle.toLowerCase());
    }
  }
  return handles;
}

function loadDiscoverState() {
  if (fs.existsSync(DISCOVER_FILE)) return safeJsonParse(fs.readFileSync(DISCOVER_FILE, 'utf-8'), { candidates: {}, lastScan: null });
  return { candidates: {}, lastScan: null };
}

function saveDiscoverState(state) {
  state.lastScan = new Date().toISOString();
  atomicWrite(DISCOVER_FILE, JSON.stringify(state, null, 2));
}

const { execSync } = require('child_process');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function searchTweets(query) {
  try {
    const raw = execSync(`bb-browser site twitter/search "${query.replace(/"/g, '\\"')}" 10`, {
      encoding: 'utf-8', timeout: 30000
    });
    const data = safeJsonParse(raw, null);
    const tweets = data?.tweets || data?.results || [];
    return tweets.map(t => ({
      handle: t.author || t.screen_name || t.user?.screen_name || '',
      name: t.name || t.user?.name || '',
      followers: t.user?.followers_count || t.followers || 0,
      text: (t.text || '').slice(0, 150),
      likes: t.likes || t.favorite_count || 0,
      retweets: t.retweets || t.retweet_count || 0,
      views: t.views || 0
    })).filter(t => t.handle);
  } catch {
    return [];
  }
}

async function scanCategory(category) {
  const queries = DISCOVER_QUERIES[category];
  if (!queries) {
    console.error(`Unknown category: ${category}. Available: ${Object.keys(DISCOVER_QUERIES).join(', ')}`);
    return {};
  }

  const tracked = getTrackedHandles();
  const candidates = {};

  for (const query of queries) {
    console.error(`  Searching: "${query}"`);
    const tweets = await searchTweets(query);
    console.error(`    ${tweets.length} tweets`);

    for (const t of tweets) {
      const handle = t.handle.toLowerCase();
      if (tracked.has(handle)) continue;

      if (!candidates[handle]) {
        candidates[handle] = {
          handle: t.handle,
          name: t.name,
          followers: t.followers,
          appearances: 0,
          totalEngagement: 0,
          queries: [],
          sampleTweet: ''
        };
      }
      candidates[handle].appearances++;
      candidates[handle].totalEngagement += (t.likes + t.retweets);
      candidates[handle].followers = Math.max(candidates[handle].followers, t.followers);
      if (!candidates[handle].queries.includes(query)) candidates[handle].queries.push(query);
      if (t.likes > (candidates[handle].bestLikes || 0)) {
        candidates[handle].bestLikes = t.likes;
        candidates[handle].sampleTweet = t.text;
      }
    }

    await sleep(2000 + Math.random() * 3000);
  }

  return candidates;
}

function rankCandidates(candidates) {
  return Object.values(candidates)
    .map(c => ({
      ...c,
      // Score: appearances × log(followers) × log(engagement+1)
      score: c.appearances * Math.log10(c.followers + 1) * Math.log10(c.totalEngagement + 1)
    }))
    .sort((a, b) => b.score - a.score);
}

// CLI
(async () => {
  const action = process.argv[2];

  if (action === 'list') {
    const config = loadConfig();
    for (const [cat, accounts] of Object.entries(config.x_accounts)) {
      console.log(`\n${cat} (${accounts.length}):`);
      for (const a of accounts) console.log(`  @${a.handle} — ${a.name}`);
    }
    return;
  }

  if (action === 'scan') {
    const category = process.argv[3];
    const categories = category ? [category] : Object.keys(DISCOVER_QUERIES);
    const state = loadDiscoverState();

    for (const cat of categories) {
      console.error(`\nScanning ${cat}...`);
      const newCandidates = await scanCategory(cat);

      for (const [handle, data] of Object.entries(newCandidates)) {
        if (state.candidates[handle]) {
          state.candidates[handle].appearances += data.appearances;
          state.candidates[handle].totalEngagement += data.totalEngagement;
          state.candidates[handle].followers = Math.max(state.candidates[handle].followers, data.followers);
          for (const q of data.queries) {
            if (!state.candidates[handle].queries.includes(q)) state.candidates[handle].queries.push(q);
          }
        } else {
          state.candidates[handle] = { ...data, category: cat, discoveredAt: today() };
        }
      }
    }

    saveDiscoverState(state);
    const ranked = rankCandidates(state.candidates).slice(0, 15);
    appendToLog('discover-accounts', `Scanned ${categories.join(',')}. ${Object.keys(state.candidates).length} candidates, top: @${ranked[0]?.handle || '?'}`);

    console.log(JSON.stringify({
      status: 'ok',
      totalCandidates: Object.keys(state.candidates).length,
      top10: ranked.slice(0, 10).map(c => ({
        handle: c.handle, name: c.name, followers: c.followers,
        appearances: c.appearances, engagement: c.totalEngagement,
        score: Math.round(c.score * 10) / 10,
        queries: c.queries.slice(0, 3)
      }))
    }, null, 2));
    return;
  }

  if (action === 'enrich') {
    // Fetch profile for top candidates missing follower data
    const state = loadDiscoverState();
    const tracked = getTrackedHandles();
    const toEnrich = Object.values(state.candidates)
      .filter(c => !tracked.has(c.handle.toLowerCase()) && !c.followers)
      .sort((a, b) => b.appearances - a.appearances)
      .slice(0, 20);

    console.error(`Enriching ${toEnrich.length} profiles...`);
    for (const c of toEnrich) {
      try {
        const raw = execSync(`bb-browser site twitter/user ${c.handle}`, { encoding: 'utf-8', timeout: 15000 });
        const user = safeJsonParse(raw, {});
        c.followers = user.followers_count || user.followers || 0;
        c.name = user.name || c.name;
        state.candidates[c.handle.toLowerCase()] = c;
        console.error(`  @${c.handle}: ${c.followers.toLocaleString()} followers`);
      } catch {
        console.error(`  @${c.handle}: failed`);
      }
      await sleep(3000 + Math.random() * 5000);
    }
    saveDiscoverState(state);
    console.log(JSON.stringify({ status: 'ok', enriched: toEnrich.length }));
    return;
  }

  if (action === 'suggest') {
    const state = loadDiscoverState();
    if (Object.keys(state.candidates).length === 0) {
      console.log('No candidates yet. Run "scan" first.');
      return;
    }
    const tracked = getTrackedHandles();
    const ranked = rankCandidates(state.candidates)
      .filter(c => !tracked.has(c.handle.toLowerCase()))
      .slice(0, 20);

    console.log(`\nTop untracked accounts (last scan: ${state.lastScan}):\n`);
    console.log('| Rank | Handle | Name | Followers | Appearances | Engagement | Score | Sample Query |');
    console.log('|---|---|---|---|---|---|---|---|');
    ranked.forEach((c, i) => {
      console.log(`| ${i + 1} | @${c.handle} | ${c.name} | ${c.followers.toLocaleString()} | ${c.appearances} | ${c.totalEngagement.toLocaleString()} | ${Math.round(c.score)} | ${c.queries[0]} |`);
    });
    return;
  }

  console.log(`Usage: discover-accounts.js <action>

Actions:
  scan [category]    Search trending topics, find untracked high-value accounts
                     Categories: ${Object.keys(DISCOVER_QUERIES).join(', ')}
  suggest            Show ranked suggestions for new accounts to track
  list               List all currently tracked accounts`);
})();
