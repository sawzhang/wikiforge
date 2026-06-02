#!/usr/bin/env node

// Xiaohongshu content collector for knowledge-base.
// Calls xiaohongshu-mcp HTTP API to search feeds by keywords.
//
// Usage:
//   node scripts/fetch-xiaohongshu.js [keyword-group]  # fetch one group (default: all)
//   node scripts/fetch-xiaohongshu.js list              # list configured keywords
//   node scripts/fetch-xiaohongshu.js single "瑞幸新品"  # search single keyword
//
// Requires: xiaohongshu-mcp server running at localhost:18060
//   Start: cd ~/xiaohongshu-mcp && go run . -port :18060 -headless true

const fs = require('fs');
const path = require('path');
const http = require('http');
const { atomicWrite, slugify, today, appendToLog, safeJsonParse } = require('./save-digest.js');

const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'raw');
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'sources.json'), 'utf-8'));
const SEEN_FILE = path.join(ROOT, 'state-xiaohongshu.json');
const XHS_API = 'http://localhost:18060/api/v1/feeds/search';

// Anti-block throttle (config/config.json → antiDetection.xiaohongshu). Long human-like
// delays + a per-cycle keyword cap that rotates across runs so we never burst all
// keywords at once — bursting is what gets the XHS session blocked / invalidated.
const ANTI = (safeJsonParse(fs.readFileSync(path.join(ROOT, 'config', 'config.json'), 'utf-8'), {}).antiDetection || {}).xiaohongshu || {};
const DELAY_MIN = (ANTI.minDelaySeconds || 20) * 1000;
const DELAY_MAX = (ANTI.maxDelaySeconds || 45) * 1000;
const MAX_KEYWORDS = ANTI.maxKeywordsPerCycle || 5;

function loadSeen() {
  if (fs.existsSync(SEEN_FILE)) {
    return safeJsonParse(fs.readFileSync(SEEN_FILE, 'utf-8'), { ids: {} });
  }
  return { ids: {} };
}

function saveSeen(seen) {
  const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000; // 14 days
  const pruned = {};
  for (const [id, ts] of Object.entries(seen.ids)) {
    if (ts > cutoff) pruned[id] = ts;
  }
  seen.ids = pruned;
  atomicWrite(SEEN_FILE, JSON.stringify(seen, null, 2));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function randomDelay() {
  return DELAY_MIN + Math.floor(Math.random() * (DELAY_MAX - DELAY_MIN));
}

function searchFeeds(keyword, filters = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ keyword, filters: { sort_by: '最新', note_type: '图文', ...filters } });
    const url = new URL(XHS_API);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      timeout: 60000
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        const parsed = safeJsonParse(data, null);
        if (parsed && parsed.success) {
          resolve(parsed.data?.feeds || []);
        } else {
          reject(new Error(parsed?.message || 'API error'));
        }
      });
    });
    req.on('error', (e) => {
      if (e.code === 'ECONNREFUSED') {
        reject(new Error('xiaohongshu-mcp not running. Start: cd ~/xiaohongshu-mcp && go run . -port :18060 -headless true'));
      } else {
        reject(e);
      }
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.write(body);
    req.end();
  });
}

function extractFeedData(feed) {
  const card = feed.noteCard || {};
  const interact = card.interactInfo || {};
  return {
    id: feed.id,
    title: card.displayTitle || card.title || '',
    type: card.type === 'video' ? 'video' : 'image',
    user: card.user?.nickname || '',
    likes: interact.likedCount || 0,
    collected: interact.collectedCount || 0,
    comments: interact.commentCount || 0,
    cover: card.cover?.urlDefault || '',
    url: `https://www.xiaohongshu.com/explore/${feed.id}`
  };
}

async function searchKeyword(keyword) {
  try {
    const feeds = await searchFeeds(keyword);
    const articles = feeds.map(extractFeedData).filter(a => a.title);
    return { keyword, articles, error: null };
  } catch (e) {
    return { keyword, articles: [], error: e.message };
  }
}

async function fetchAllKeywords() {
  // manual (hand-curated) + auto (machine-promoted new products) keywords
  const manual = CONFIG.xiaohongshu?.search_keywords || [];
  const auto = (CONFIG.xiaohongshu?.auto_keywords || []).map(a => a.keyword).filter(Boolean);
  const allKeywords = [...new Set([...manual, ...auto])];
  if (allKeywords.length === 0) {
    console.error('No xiaohongshu keywords configured in sources.json');
    process.exit(1);
  }

  const seen = loadSeen();

  // Rotate through the keyword list MAX_KEYWORDS per cycle (persisted offset) so a
  // single run never bursts all ~20 searches — full coverage spreads over cycles.
  const offset = seen.kwOffset || 0;
  const keywords = allKeywords.length <= MAX_KEYWORDS
    ? allKeywords
    : Array.from({ length: MAX_KEYWORDS }, (_, i) => allKeywords[(offset + i) % allKeywords.length]);
  seen.kwOffset = (offset + MAX_KEYWORDS) % allKeywords.length;
  console.error(`  keywords this cycle: ${keywords.length}/${allKeywords.length} (offset ${offset}), delay ${DELAY_MIN / 1000}-${DELAY_MAX / 1000}s`);
  const results = [];
  let totalNew = 0;
  let errored = 0;
  let mcpDown = false;

  for (const keyword of keywords) {
    console.error(`  Searching: ${keyword}`);
    const result = await searchKeyword(keyword);

    if (result.error) {
      console.error(`    ✗ ${keyword}: ${result.error}`);
      results.push(result);
      errored++;
      if (result.error.includes('not running')) { mcpDown = true; break; }
      await sleep(randomDelay());
      continue;
    }

    const newArticles = result.articles.filter(a => !seen.ids[a.id]);
    const skipped = result.articles.length - newArticles.length;

    for (const article of newArticles) {
      seen.ids[article.id] = Date.now();
    }

    result.articles = newArticles;
    totalNew += newArticles.length;
    console.error(`    ✓ ${keyword}: ${newArticles.length} new, ${skipped} seen`);
    results.push(result);

    await sleep(randomDelay());
  }

  // Save raw data
  if (totalNew > 0) {
    const dir = path.join(RAW_DIR, 'xiaohongshu', today());
    fs.mkdirSync(dir, { recursive: true });
    const filename = `search-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
    atomicWrite(path.join(dir, filename), JSON.stringify({
      fetchedAt: new Date().toISOString(),
      results: results.filter(r => r.articles.length > 0)
    }, null, 2));
  }

  saveSeen(seen);
  return { totalNew, keywords: results.length, errored, mcpDown };
}

// CLI
(async () => {
  const action = process.argv[2];

  if (action === 'list') {
    console.log('Search keywords:');
    for (const kw of CONFIG.xiaohongshu?.search_keywords || []) {
      console.log(`  - ${kw}`);
    }
    console.log('\nMonitor accounts:');
    for (const acc of CONFIG.xiaohongshu?.monitor_accounts || []) {
      console.log(`  - ${acc}`);
    }
    return;
  }

  if (action === 'single') {
    const keyword = process.argv.slice(3).join(' ');
    if (!keyword) { console.error('Usage: fetch-xiaohongshu.js single <keyword>'); process.exit(1); }
    const result = await searchKeyword(keyword);
    if (result.error) {
      console.error(`Error: ${result.error}`);
      process.exit(1);
    }
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const result = await fetchAllKeywords();

  // Honest status: don't fake "ok" when the MCP is down or every keyword errored.
  if (result.mcpDown) {
    appendToLog('xiaohongshu', `FAILED: MCP not running (${result.errored} keyword(s) errored before abort)`);
    console.error(JSON.stringify({ status: 'error', error: 'mcp_down', ...result }));
    process.exit(1);
  }
  if (result.keywords > 0 && result.errored === result.keywords) {
    appendToLog('xiaohongshu', `FAILED: all ${result.errored} keywords errored, 0 saved`);
    console.error(JSON.stringify({ status: 'error', error: 'all_errored', ...result }));
    process.exit(1);
  }

  const note = result.errored ? ` (${result.errored} keyword(s) errored)` : '';
  appendToLog('xiaohongshu', `${result.totalNew} new posts across ${result.keywords} keywords${note}`);
  console.log(JSON.stringify({ status: 'ok', ...result }));
})();
