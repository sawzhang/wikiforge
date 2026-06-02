#!/usr/bin/env node

// RSS feed fetcher for knowledge-base.
// Pulls articles from configured RSS feeds, deduplicates, saves to raw/rss/.
//
// Usage:
//   node scripts/fetch-rss.js [category]        # fetch one category (default: all)
//   node scripts/fetch-rss.js list               # list configured feeds
//   node scripts/fetch-rss.js coffee_media       # fetch only coffee_media feeds
//
// Requires: WebFetch (Claude Code tool) or curl fallback for RSS XML parsing.
// Since this runs as a Node.js script, it uses https module + simple XML parsing.

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { atomicWrite, slugify, today, appendToLog, safeJsonParse } = require('./save-digest.js');

const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'raw');
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'sources.json'), 'utf-8'));
const SEEN_FILE = path.join(ROOT, 'state-rss.json');

function loadSeen() {
  if (fs.existsSync(SEEN_FILE)) {
    return safeJsonParse(fs.readFileSync(SEEN_FILE, 'utf-8'), { urls: {} });
  }
  return { urls: {} };
}

function saveSeen(seen) {
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const pruned = {};
  for (const [url, ts] of Object.entries(seen.urls)) {
    if (ts > cutoff) pruned[url] = ts;
  }
  seen.urls = pruned;
  atomicWrite(SEEN_FILE, JSON.stringify(seen, null, 2));
}

const { execSync } = require('child_process');
const PROXY = 'http://127.0.0.1:1087';

function fetchUrl(url, timeout = 15000) {
  // Use curl with proxy for reliable fetching (handles redirects, SSL, proxy)
  return new Promise((resolve, reject) => {
    try {
      const data = execSync(
        `curl -sL --proxy "${PROXY}" --max-time ${Math.floor(timeout / 1000)} -H "User-Agent: Mozilla/5.0 knowledge-base-rss/1.0" -H "Accept: application/rss+xml, application/xml, text/xml, */*" "${url}"`,
        { encoding: 'utf-8', timeout: timeout + 5000, maxBuffer: 5 * 1024 * 1024 }
      );
      resolve(data);
    } catch (e) {
      // Fallback: try without proxy for non-China sources
      try {
        const data = execSync(
          `curl -sL --max-time ${Math.floor(timeout / 1000)} -H "User-Agent: Mozilla/5.0 knowledge-base-rss/1.0" "${url}"`,
          { encoding: 'utf-8', timeout: timeout + 5000, maxBuffer: 5 * 1024 * 1024 }
        );
        resolve(data);
      } catch (e2) {
        reject(new Error(e2.message?.slice(0, 200) || 'fetch failed'));
      }
    }
  });
}

// Simple XML → articles parser (no dependencies)
function parseRss(xml) {
  const articles = [];
  // Match <item> or <entry> blocks
  const itemRegex = /<(?:item|entry)[\s>]([\s\S]*?)<\/(?:item|entry)>/gi;
  let match;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const title = extractTag(block, 'title');
    const link = extractLink(block);
    const pubDate = extractTag(block, 'pubDate') || extractTag(block, 'published') || extractTag(block, 'updated');
    const description = extractTag(block, 'description') || extractTag(block, 'summary') || extractTag(block, 'content');
    const cleanDesc = description ? description.replace(/<[^>]*>/g, '').replace(/&[a-z]+;/gi, ' ').trim().slice(0, 500) : '';

    if (title && link) {
      articles.push({ title: cleanCdata(title), link, pubDate: pubDate || '', description: cleanDesc });
    }
  }
  return articles;
}

function extractTag(block, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? m[1].trim() : null;
}

function extractLink(block) {
  // RSS <link>url</link> or Atom <link href="url"/>
  const atomLink = block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  if (atomLink) return atomLink[1];
  const rssLink = extractTag(block, 'link');
  return rssLink || null;
}

function cleanCdata(text) {
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]*>/g, '').trim();
}

async function fetchFeed(feed) {
  try {
    const xml = await fetchUrl(feed.url);
    const articles = parseRss(xml);
    return { feed: feed.name, domain: feed.domain, lang: feed.lang, articles, error: null };
  } catch (e) {
    return { feed: feed.name, domain: feed.domain, lang: feed.lang, articles: [], error: e.message };
  }
}

async function fetchCategory(categoryName) {
  const feeds = CONFIG.rss_feeds?.[categoryName];
  if (!feeds) {
    console.error(`Category "${categoryName}" not found. Available: ${Object.keys(CONFIG.rss_feeds || {}).join(', ')}`);
    process.exit(1);
  }

  const seen = loadSeen();
  const results = [];
  let totalNew = 0;
  let totalSkipped = 0;

  for (const feed of feeds) {
    const result = await fetchFeed(feed);
    if (result.error) {
      console.error(`  ✗ ${feed.name}: ${result.error}`);
      results.push(result);
      continue;
    }

    const newArticles = result.articles.filter(a => !seen.urls[a.link]);
    const skipped = result.articles.length - newArticles.length;

    for (const article of newArticles) {
      seen.urls[article.link] = Date.now();
    }

    result.articles = newArticles;
    result.total = newArticles.length + skipped;
    totalNew += newArticles.length;
    totalSkipped += skipped;

    console.error(`  ✓ ${feed.name}: ${newArticles.length} new, ${skipped} seen (${result.total} total)`);
    results.push(result);
  }

  // Save raw data
  if (totalNew > 0) {
    const dir = path.join(RAW_DIR, 'rss', today());
    fs.mkdirSync(dir, { recursive: true });
    const filename = `${slugify(categoryName)}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
    atomicWrite(path.join(dir, filename), JSON.stringify({
      category: categoryName,
      fetchedAt: new Date().toISOString(),
      results: results.filter(r => r.articles.length > 0)
    }, null, 2));
  }

  saveSeen(seen);
  return { category: categoryName, totalNew, totalSkipped, feeds: results.length };
}

async function fetchAll() {
  const categories = Object.keys(CONFIG.rss_feeds || {});
  const summary = [];
  for (const cat of categories) {
    console.error(`\nFetching ${cat}...`);
    const result = await fetchCategory(cat);
    summary.push(result);
  }
  return summary;
}

// CLI
(async () => {
  const action = process.argv[2];

  if (action === 'list') {
    const feeds = CONFIG.rss_feeds || {};
    for (const [cat, list] of Object.entries(feeds)) {
      console.log(`\n${cat}:`);
      for (const f of list) console.log(`  - ${f.name} (${f.lang}) → ${f.url}`);
    }
    return;
  }

  if (action && action !== 'all') {
    const result = await fetchCategory(action);
    appendToLog('rss', `${result.category}: ${result.totalNew} new articles`);
    console.log(JSON.stringify(result));
    return;
  }

  const results = await fetchAll();
  const totalNew = results.reduce((s, r) => s + r.totalNew, 0);
  appendToLog('rss', `all feeds: ${totalNew} new articles across ${results.length} categories`);
  console.log(JSON.stringify({ status: 'ok', totalNew, categories: results }));
})();
