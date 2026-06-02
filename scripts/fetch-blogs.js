#!/usr/bin/env node

// Blog article fetcher for knowledge-base.
// Fetches latest articles from configured blog URLs via curl + HTML parsing.
//
// Usage:
//   node scripts/fetch-blogs.js [all]     # fetch all blogs
//   node scripts/fetch-blogs.js list      # list configured blogs
//
// Note: blogs don't have standard RSS, so we extract <a> tags with article-like patterns.

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { atomicWrite, slugify, today, appendToLog, safeJsonParse } = require('./save-digest.js');

const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'raw');
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'sources.json'), 'utf-8'));
const SEEN_FILE = path.join(ROOT, 'state-blogs.json');
const PROXY = 'http://127.0.0.1:1087';

function loadSeen() {
  if (fs.existsSync(SEEN_FILE)) return safeJsonParse(fs.readFileSync(SEEN_FILE, 'utf-8'), { urls: {} });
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

function fetchPage(url) {
  try {
    return execSync(
      `curl -sL --proxy "${PROXY}" --max-time 15 -H "User-Agent: Mozilla/5.0 knowledge-base/1.0" "${url}"`,
      { encoding: 'utf-8', timeout: 20000, maxBuffer: 5 * 1024 * 1024 }
    );
  } catch {
    try {
      return execSync(
        `curl -sL --max-time 15 -H "User-Agent: Mozilla/5.0 knowledge-base/1.0" "${url}"`,
        { encoding: 'utf-8', timeout: 20000, maxBuffer: 5 * 1024 * 1024 }
      );
    } catch {
      return null;
    }
  }
}

function extractArticles(html, baseUrl) {
  if (!html) return [];
  const articles = [];
  const seen = new Set();

  // Match <a> tags with href containing article-like paths
  const linkRegex = /<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRegex.exec(html)) !== null) {
    let href = match[1];
    const text = match[2].replace(/<[^>]*>/g, '').trim();

    if (!text || text.length < 10 || text.length > 200) continue;
    if (/sign.in|login|subscribe|cookie|privacy|terms|nav|menu|footer/i.test(href)) continue;
    if (/^\s*(menu|home|about|contact|search|sign)/i.test(text)) continue;

    // Resolve relative URLs
    if (href.startsWith('/')) {
      const base = new URL(baseUrl);
      href = `${base.protocol}//${base.host}${href}`;
    } else if (!href.startsWith('http')) {
      continue;
    }

    // Dedup by URL
    if (seen.has(href)) continue;
    seen.add(href);

    // Filter for article-like patterns
    const isArticle = /\/blog\/|\/news\/|\/post\/|\/article\/|\/\d{4}\/|\/p\/|\/discover\//.test(href);
    if (isArticle && text.length > 15) {
      articles.push({ title: text, link: href });
    }
  }

  return articles.slice(0, 10);
}

async function fetchAllBlogs() {
  const blogs = CONFIG.blogs || [];
  if (blogs.length === 0) {
    console.error('No blogs configured in sources.json');
    process.exit(1);
  }

  const seen = loadSeen();
  const results = [];
  let totalNew = 0;

  for (const blog of blogs) {
    console.error(`  Fetching ${blog.name}...`);
    const html = fetchPage(blog.url);
    if (!html) {
      console.error(`    ✗ ${blog.name}: fetch failed`);
      results.push({ blog: blog.name, articles: [], error: 'fetch failed' });
      continue;
    }

    const articles = extractArticles(html, blog.url);
    const newArticles = articles.filter(a => !seen.urls[a.link]);
    const skipped = articles.length - newArticles.length;

    for (const a of newArticles) seen.urls[a.link] = Date.now();

    totalNew += newArticles.length;
    console.error(`    ✓ ${blog.name}: ${newArticles.length} new, ${skipped} seen (${articles.length} found)`);
    results.push({ blog: blog.name, url: blog.url, articles: newArticles });
  }

  if (totalNew > 0) {
    const dir = path.join(RAW_DIR, 'blogs', today());
    fs.mkdirSync(dir, { recursive: true });
    const filename = `blogs-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
    atomicWrite(path.join(dir, filename), JSON.stringify({
      fetchedAt: new Date().toISOString(),
      results: results.filter(r => r.articles.length > 0)
    }, null, 2));
  }

  saveSeen(seen);
  return { totalNew, blogs: results.length };
}

// CLI
(async () => {
  const action = process.argv[2];

  if (action === 'list') {
    for (const b of CONFIG.blogs || []) {
      console.log(`  - ${b.name} → ${b.url}`);
    }
    return;
  }

  const result = await fetchAllBlogs();
  appendToLog('blogs', `${result.totalNew} new articles from ${result.blogs} blogs`);
  console.log(JSON.stringify({ status: 'ok', ...result }));
})();
