#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { WIKI_DIR } = require('./save-digest.js');

const INDEX_FILE = path.join(WIKI_DIR, '_search.json');

const STOPWORDS = new Set([
  'the','a','an','is','are','was','were','be','been','have','has','had',
  'do','does','did','will','would','could','should','may','might','can',
  'shall','this','that','these','those','it','its','in','on','at','to',
  'for','of','with','by','from','as','or','and','but','not','no','if',
  'then','than','so','up','out','about','into','over','after','before',
  'between','under','above','below','each','every','all','both','few',
  'more','most','other','some','such','only','own','same','too','very',
  'just','also','now','here','there','when','where','how','what','which',
  'who','whom','why',
  '的','是','了','在','和','与','对','从','中','为','被','有','也','等','及',
  '个','这','那','都','而','或','但','不','到','把','让','用','着','过'
]);

function tokenize(text) {
  const latin = text.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2);
  // CJK: bigram (2-char sliding window) per run so a query like \u6d77\u76d0\u7126\u7cd6 matches a
  // document containing \u6d77\u76d0\u7126\u7cd6\u62ff\u94c1. Whole-run matching never worked for Chinese.
  const cjk = [];
  for (const run of (text.match(/[\u4e00-\u9fff]+/g) || [])) {
    for (let i = 0; i < run.length - 1; i++) cjk.push(run.slice(i, i + 2));
  }
  return [...latin, ...cjk].filter(w => !STOPWORDS.has(w));
}

function getTitle(content) {
  const m = content.match(/^#\s+(.+)/m);
  return m ? m[1].trim() : '';
}

function collectPages() {
  const dirs = ['companies', 'concepts', 'people', 'coffee', 'investing', 'reflection', 'content-log', 'timeline', '_daily'];
  const pages = {};
  for (const dir of dirs) {
    const dirPath = path.join(WIKI_DIR, dir);
    if (!fs.existsSync(dirPath)) continue;
    for (const file of fs.readdirSync(dirPath)) {
      if (!file.endsWith('.md')) continue;
      const slug = `${dir}/${file.replace(/\.md$/, '')}`;
      const content = fs.readFileSync(path.join(dirPath, file), 'utf8');
      const tokens = tokenize(content);
      const terms = {};
      for (const t of tokens) terms[t] = (terms[t] || 0) + 1;
      pages[slug] = { title: getTitle(content), words: tokens.length, terms };
    }
  }
  return pages;
}

function buildIdf(pages) {
  const docCount = Object.keys(pages).length;
  const df = {};
  for (const { terms } of Object.values(pages)) {
    for (const term of Object.keys(terms)) {
      df[term] = (df[term] || 0) + 1;
    }
  }
  const idf = {};
  for (const [term, count] of Object.entries(df)) {
    idf[term] = Math.log(docCount / count);
  }
  return idf;
}

function build() {
  const pages = collectPages();
  const docCount = Object.keys(pages).length;
  const idf = buildIdf(pages);
  const index = { builtAt: new Date().toISOString(), docCount, pages, idf };
  fs.writeFileSync(INDEX_FILE, JSON.stringify(index, null, 2));
  console.log(`Built index: ${docCount} pages, ${Object.keys(idf).length} unique terms → wiki/_search.json`);
}

function loadIndex() {
  if (!fs.existsSync(INDEX_FILE)) {
    console.error('Index not found. Run: node scripts/search-index.js build');
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
}

function search(query, topN = 5) {
  const index = loadIndex();
  const queryTerms = tokenize(query);
  if (!queryTerms.length) { console.log('No searchable terms in query.'); return; }

  const scores = {};
  for (const [slug, { terms, words }] of Object.entries(index.pages)) {
    let score = 0;
    for (const term of queryTerms) {
      if (terms[term]) {
        const tf = terms[term] / words;
        const idf = index.idf[term] || 0;
        score += tf * idf;
      }
    }
    if (score > 0) scores[slug] = score;
  }

  const results = Object.entries(scores).sort((a, b) => b[1] - a[1]).slice(0, topN);
  if (!results.length) { console.log('No results.'); return; }

  console.log(`Top ${results.length} results for "${query}":\n`);
  for (const [slug, score] of results) {
    const { title } = index.pages[slug];
    console.log(`  ${score.toFixed(4)}  ${slug}  ${title ? `(${title})` : ''}`);
  }
}

function stats() {
  const index = loadIndex();
  const termCount = Object.keys(index.idf).length;
  const totalWords = Object.values(index.pages).reduce((s, p) => s + p.words, 0);
  console.log(`Index built:  ${index.builtAt}`);
  console.log(`Pages:        ${index.docCount}`);
  console.log(`Unique terms: ${termCount}`);
  console.log(`Total words:  ${totalWords}`);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'build') build();
else if (cmd === 'search') search(args.join(' '));
else if (cmd === 'stats') stats();
else {
  console.log('Usage:');
  console.log('  node scripts/search-index.js build');
  console.log('  node scripts/search-index.js search "query"');
  console.log('  node scripts/search-index.js stats');
}
