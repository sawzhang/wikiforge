#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'raw');
const WIKI_DIR = path.join(ROOT, 'wiki');
const STATE_FILE = path.join(ROOT, 'state.json');
const STATE_BACKUP = path.join(ROOT, 'state.json.bak');

function ensureDirs() {
  const dirs = [
    path.join(RAW_DIR, 'tweets'),
    path.join(RAW_DIR, 'screenshots'),
    path.join(RAW_DIR, 'blogs'),
    path.join(RAW_DIR, 'papers'),
    path.join(WIKI_DIR, '_daily'),
    path.join(WIKI_DIR, 'companies'),
    path.join(WIKI_DIR, 'concepts'),
    path.join(WIKI_DIR, 'people'),
    path.join(WIKI_DIR, 'timeline'),
    path.join(WIKI_DIR, 'coffee'),
    path.join(WIKI_DIR, 'investing'),
    path.join(WIKI_DIR, 'reflection'),
    path.join(WIKI_DIR, 'content-log'),
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function defaultState() {
  return {
    lastScrape: null,
    scrapeCount: 0,
    currentRotation: 0,
    seenTweets: {},
    seenPapers: {},
    wikiStats: { companies: 0, concepts: 0, people: 0, dailyDigests: 0, totalWords: 0 }
  };
}

// --- Atomic file write: write to .tmp then rename ---

function atomicWrite(filepath, content) {
  const tmp = filepath + '.tmp';
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, filepath);
}

// --- Safe JSON parse with fallback ---

function safeJsonParse(content, fallback) {
  try {
    return JSON.parse(content);
  } catch {
    return fallback;
  }
}

// --- State ---

function loadState() {
  // Try primary state file
  if (fs.existsSync(STATE_FILE)) {
    const raw = fs.readFileSync(STATE_FILE, 'utf-8');
    const parsed = safeJsonParse(raw, null);
    if (parsed && typeof parsed === 'object') {
      // Merge with defaults to handle missing fields from older versions
      return { ...defaultState(), ...parsed };
    }
    console.error('Warning: state.json corrupted, trying backup...');
  }

  // Try backup
  if (fs.existsSync(STATE_BACKUP)) {
    const raw = fs.readFileSync(STATE_BACKUP, 'utf-8');
    const parsed = safeJsonParse(raw, null);
    if (parsed && typeof parsed === 'object') {
      console.error('Recovered state from backup');
      return { ...defaultState(), ...parsed };
    }
  }

  // Fresh start
  return defaultState();
}

function saveState(state) {
  // Backup current state before overwriting
  if (fs.existsSync(STATE_FILE)) {
    try { fs.copyFileSync(STATE_FILE, STATE_BACKUP); } catch {}
  }

  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const prunedTweets = {};
  for (const [id, ts] of Object.entries(state.seenTweets || {})) {
    if (ts > cutoff) prunedTweets[id] = ts;
  }
  state.seenTweets = prunedTweets;

  const paperCutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const prunedPapers = {};
  for (const [id, ts] of Object.entries(state.seenPapers || {})) {
    if (ts > paperCutoff) prunedPapers[id] = ts;
  }
  state.seenPapers = prunedPapers;
  state.lastScrape = new Date().toISOString();
  state.wikiStats = computeWikiStats();

  atomicWrite(STATE_FILE, JSON.stringify(state, null, 2));
  return state;
}

// Lightweight state update: only update specific fields without full recompute
function patchState(updates) {
  const state = loadState();
  Object.assign(state, updates);
  if (fs.existsSync(STATE_FILE)) {
    try { fs.copyFileSync(STATE_FILE, STATE_BACKUP); } catch {}
  }
  atomicWrite(STATE_FILE, JSON.stringify(state, null, 2));
  return state;
}

// --- Raw Data ---

function saveRawTweets(handle, data, seenTweets) {
  const dir = path.join(RAW_DIR, 'tweets', today());
  fs.mkdirSync(dir, { recursive: true });
  const filepath = path.join(dir, `${handle}.json`);

  if (seenTweets && data.tweets) {
    const before = data.tweets.length;
    data.tweets = data.tweets.filter(t => !seenTweets[t.id]);
    data.count = data.tweets.length;
    data.deduped = before - data.count;
  }

  atomicWrite(filepath, JSON.stringify(data, null, 2));
  return { filepath, newCount: data.count, deduped: data.deduped || 0 };
}

function saveRawPapers(source, data, seenPapers) {
  const dir = path.join(RAW_DIR, 'papers', today());
  fs.mkdirSync(dir, { recursive: true });
  const filepath = path.join(dir, `${slugify(source)}-${timestamp()}.json`);

  if (seenPapers && data.papers) {
    const before = data.papers.length;
    data.papers = data.papers.filter(p => !seenPapers[p.id]);
    data.deduped = before - data.papers.length;
  }

  atomicWrite(filepath, JSON.stringify(data, null, 2));
  return { filepath, newCount: (data.papers || []).length, deduped: data.deduped || 0 };
}

function markSeen(state, tweetIds, paperIds) {
  const now = Date.now();
  if (tweetIds) tweetIds.forEach(id => { state.seenTweets[id] = now; });
  if (paperIds) paperIds.forEach(id => { state.seenPapers[id] = now; });
  return state;
}

function getRotationBatch(config, rotation) {
  const categories = ['ai_labs', 'ai_leaders', 'ai_builders', 'ai_research', 'ai_educators', 'coffee_industry', 'milk_tea', 'investing'];
  const idx = rotation % categories.length;
  const cat = categories[idx];
  if (cat === 'ai_research') {
    return { category: cat, accounts: [...(config.x_accounts.ai_research || []), ...(config.x_accounts.mixed || [])] };
  }
  return { category: cat, accounts: config.x_accounts[cat] || [] };
}

function getPaperSources(config, scrapeCount) {
  const sources = config.papers?.sources || [];
  const rotation = scrapeCount % 3;
  if (rotation === 0) return sources.filter(s => s.category === 'cs.AI' || s.type === 'huggingface');
  if (rotation === 1) return sources.filter(s => s.category === 'cs.CL' || s.category === 'cs.MA');
  return sources.filter(s => s.category === 'cs.LG');
}

// Determine which extra sources to run this cycle.
// RSS: every 6 cycles. YouTube: every 12 cycles. XHS: every 12 cycles offset.
// Discover (accounts): every 24 cycles. Products (new-product discovery): every 6
// cycles offset. Products report: every 24 cycles offset.
function getExtraSources(scrapeCount) {
  const extras = [];
  if (scrapeCount % 6 === 0) extras.push('rss');
  if (scrapeCount % 12 === 0) extras.push('youtube');
  // XHS-touching jobs are spaced out and never share a cycle (anti-block): products
  // every 12 cycles, xiaohongshu keyword sweep every 12 cycles offset by 6.
  if (scrapeCount % 12 === 6) extras.push('xiaohongshu');
  if (scrapeCount % 24 === 0) extras.push('discover');
  if (scrapeCount % 12 === 0) extras.push('products');
  if (scrapeCount % 24 === 12) extras.push('products-report');
  return extras;
}

function getPaperPdfDir(date) {
  const dir = path.join(RAW_DIR, 'papers', date || today(), 'pdfs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function paperPdfExists(arxivId, date) {
  const dir = path.join(RAW_DIR, 'papers', date || today(), 'pdfs');
  return fs.existsSync(path.join(dir, `${arxivId}.pdf`));
}

function loadRawPapers(date) {
  const dir = path.join(RAW_DIR, 'papers', date || today());
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      const content = fs.readFileSync(path.join(dir, f), 'utf-8');
      const parsed = safeJsonParse(content, null);
      return parsed ? { file: f, ...parsed } : null;
    })
    .filter(Boolean);
}

function loadRawTweets(date) {
  const dir = path.join(RAW_DIR, 'tweets', date || today());
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      const content = fs.readFileSync(path.join(dir, f), 'utf-8');
      const parsed = safeJsonParse(content, null);
      return parsed ? { file: f, ...parsed } : null;
    })
    .filter(Boolean);
}

// --- Wiki ---

function wikiPageExists(type, slug) {
  return fs.existsSync(path.join(WIKI_DIR, type, `${slugify(slug)}.md`));
}

function readWikiPage(type, slug) {
  const filepath = path.join(WIKI_DIR, type, `${slugify(slug)}.md`);
  if (fs.existsSync(filepath)) {
    return fs.readFileSync(filepath, 'utf-8');
  }
  return null;
}

function writeWikiPage(type, slug, content) {
  const dir = path.join(WIKI_DIR, type);
  fs.mkdirSync(dir, { recursive: true });
  const filepath = path.join(dir, `${slugify(slug)}.md`);
  atomicWrite(filepath, content);
  return filepath;
}

function appendToDailyDigest(content) {
  const dir = path.join(WIKI_DIR, '_daily');
  fs.mkdirSync(dir, { recursive: true });
  const filepath = path.join(dir, `${today()}.md`);
  if (fs.existsSync(filepath)) {
    const existing = fs.readFileSync(filepath, 'utf-8');
    atomicWrite(filepath, existing + '\n\n---\n\n' + content);
  } else {
    const header = `# Daily Digest - ${today()}\n\n`;
    atomicWrite(filepath, header + content);
  }
  return filepath;
}

function appendToLog(operation, summary) {
  const filepath = path.join(WIKI_DIR, 'log.md');
  const entry = `## [${today()}] ${operation} | ${summary}\n`;
  if (fs.existsSync(filepath)) {
    const existing = fs.readFileSync(filepath, 'utf-8');
    atomicWrite(filepath, existing + '\n' + entry);
  } else {
    atomicWrite(filepath, `# Knowledge Base Log\n\n> Append-only chronological record of all operations.\n> grep "^## \\\\[" wiki/log.md | tail -10 for recent entries.\n\n${entry}`);
  }
  return filepath;
}

function appendToJournal(sessionNarrative) {
  const filepath = path.join(WIKI_DIR, '_journal.md');
  const entry = `### ${new Date().toISOString().slice(0, 16)}\n\n${sessionNarrative}\n`;
  if (fs.existsSync(filepath)) {
    const existing = fs.readFileSync(filepath, 'utf-8');
    atomicWrite(filepath, existing + '\n---\n\n' + entry);
  } else {
    atomicWrite(filepath, `# Session Journal\n\n> Narrative record of each scrape/compile session. Read at start of every session for continuity.\n\n${entry}`);
  }
  return filepath;
}

function appendToLearnings(learning) {
  const filepath = path.join(WIKI_DIR, '_learnings.md');
  const entry = `- **[${today()}]** ${learning}\n`;
  if (fs.existsSync(filepath)) {
    const existing = fs.readFileSync(filepath, 'utf-8');
    atomicWrite(filepath, existing + entry);
  } else {
    atomicWrite(filepath, `# Learnings\n\n> Reusable insights accumulated across sessions. Read before every compile to avoid repeating mistakes.\n\n${entry}`);
  }
  return filepath;
}

function computeWikiStats() {
  const stats = { companies: 0, concepts: 0, people: 0, coffee: 0, investing: 0, reflection: 0, dailyDigests: 0, totalWords: 0 };
  const types = { companies: 'companies', concepts: 'concepts', people: 'people', coffee: 'coffee', investing: 'investing', reflection: 'reflection', dailyDigests: '_daily' };

  for (const [key, dir] of Object.entries(types)) {
    const fullDir = path.join(WIKI_DIR, dir);
    if (!fs.existsSync(fullDir)) continue;
    try {
      const files = fs.readdirSync(fullDir).filter(f => f.endsWith('.md'));
      stats[key] = files.length;
      for (const file of files) {
        try {
          const content = fs.readFileSync(path.join(fullDir, file), 'utf-8');
          stats.totalWords += content.split(/\s+/).length;
        } catch {
          // skip unreadable files
        }
      }
    } catch {
      // skip unreadable dirs
    }
  }
  return stats;
}

function listWikiPages(type) {
  const dir = path.join(WIKI_DIR, type);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.md'))
    .map(f => {
      try {
        const content = fs.readFileSync(path.join(dir, f), 'utf-8');
        const firstLine = content.split('\n').find(l => l.startsWith('# ')) || f;
        const title = firstLine.replace(/^#\s*/, '');
        return { slug: f.replace('.md', ''), title, file: f };
      } catch {
        return { slug: f.replace('.md', ''), title: f, file: f };
      }
    });
}

function rebuildIndex() {
  const companies = listWikiPages('companies');
  const people = listWikiPages('people');
  const concepts = listWikiPages('concepts');
  const coffee = listWikiPages('coffee');
  const investing = listWikiPages('investing');
  const reflection = listWikiPages('reflection');
  const dailies = listWikiPages('_daily').sort((a, b) => b.slug.localeCompare(a.slug)).slice(0, 7);
  const stats = computeWikiStats();

  let index = `# Personal Knowledge Base Index

> Auto-maintained by the compile process. Last updated: ${new Date().toISOString()}
> Stats: ${stats.companies} companies, ${stats.concepts} concepts, ${stats.people} people, ${stats.coffee} coffee, ${stats.investing} investing, ${stats.reflection} reflection, ~${stats.totalWords} words

## Companies

${companies.map(c => `- [${c.title}](companies/${c.file})`).join('\n') || '(none yet)'}

## People

${people.map(p => `- [${p.title}](people/${p.file})`).join('\n') || '(none yet)'}

## Concepts

${concepts.map(c => `- [${c.title}](concepts/${c.file})`).join('\n') || '(none yet)'}

## Coffee

${coffee.map(c => `- [${c.title}](coffee/${c.file})`).join('\n') || '(none yet)'}

## Investing

${investing.map(i => `- [${i.title}](investing/${i.file})`).join('\n') || '(none yet)'}

## Reflection

${reflection.map(r => `- [${r.title}](reflection/${r.file})`).join('\n') || '(none yet)'}

## Timeline

- [Model Releases](timeline/model-releases.md)

## Daily Digests

${dailies.map(d => `- [${d.slug}](_daily/${d.file})`).join('\n') || '(none yet)'}
`;

  atomicWrite(path.join(WIKI_DIR, '_index.md'), index);
  return index;
}

// --- Validation ---

function validateConfig() {
  const sourcesPath = path.join(ROOT, 'config', 'sources.json');
  const configPath = path.join(ROOT, 'config', 'config.json');
  const errors = [];

  if (!fs.existsSync(sourcesPath)) {
    errors.push('config/sources.json not found');
  } else {
    const parsed = safeJsonParse(fs.readFileSync(sourcesPath, 'utf-8'), null);
    if (!parsed) errors.push('config/sources.json is invalid JSON');
    else if (!parsed.x_accounts) errors.push('config/sources.json missing x_accounts');
  }

  if (!fs.existsSync(configPath)) {
    errors.push('config/config.json not found');
  } else {
    const parsed = safeJsonParse(fs.readFileSync(configPath, 'utf-8'), null);
    if (!parsed) errors.push('config/config.json is invalid JSON');
  }

  return errors;
}

// --- CLI ---

if (require.main === module) {
  ensureDirs();
  const action = process.argv[2];

  if (action === 'init') {
    const state = loadState();
    atomicWrite(STATE_FILE, JSON.stringify(state, null, 2));
    rebuildIndex();
    console.log(JSON.stringify({ status: 'ok', action: 'init' }));
  } else if (action === 'rebuild-index') {
    rebuildIndex();
    console.log(JSON.stringify({ status: 'ok', action: 'rebuild-index' }));
  } else if (action === 'stats') {
    console.log(JSON.stringify(computeWikiStats(), null, 2));
  } else if (action === 'save-state') {
    const state = loadState();
    saveState(state);
    console.log(JSON.stringify({ status: 'ok', state }));
  } else if (action === 'validate') {
    const errors = validateConfig();
    if (errors.length === 0) {
      console.log(JSON.stringify({ status: 'ok', message: 'All configs valid' }));
    } else {
      console.error(JSON.stringify({ status: 'error', errors }));
      process.exit(1);
    }
  } else if (action === 'scrape-account') {
    // Usage: node save-digest.js scrape-account <handle>
    // Runs bb-browser, dedup against seenTweets, saves to raw/tweets/{date}/{handle}.json
    const handle = process.argv[3];
    if (!handle) { console.error('Usage: save-digest.js scrape-account <handle>'); process.exit(1); }
    const { execSync } = require('child_process');
    try {
      const raw = execSync(`bb-browser site twitter/tweets ${handle} 10`, { encoding: 'utf-8', timeout: 30000 });
      const data = JSON.parse(raw);
      const state = loadState();
      const result = saveRawTweets(handle, data, state.seenTweets);
      const newIds = (data.tweets || []).map(t => t.id);
      markSeen(state, newIds, null);
      patchState({ seenTweets: state.seenTweets });
      console.log(JSON.stringify({ status: 'ok', handle, ...result }));
    } catch (e) {
      const msg = e.message || '';
      if (msg.includes('ct0')) console.error(JSON.stringify({ status: 'error', error: 'no_ct0', message: 'Twitter login expired' }));
      else console.error(JSON.stringify({ status: 'error', error: 'scrape_failed', handle, message: msg.slice(0, 200) }));
      process.exit(1);
    }
  } else if (action === 'batch-info') {
    // Usage: node save-digest.js batch-info
    // Prints current rotation batch and paper sources
    const sourcesPath = path.join(ROOT, 'config', 'sources.json');
    const config = JSON.parse(fs.readFileSync(sourcesPath, 'utf-8'));
    const state = loadState();
    const batch = getRotationBatch(config, state.currentRotation);
    const papers = getPaperSources(config, state.scrapeCount);
    const extras = getExtraSources(state.scrapeCount);
    console.log(JSON.stringify({
      scrapeCount: state.scrapeCount,
      currentRotation: state.currentRotation,
      twitterBatch: { category: batch.category, accounts: batch.accounts.map(a => a.handle) },
      paperSources: papers.map(s => s.name),
      extraSources: extras
    }, null, 2));
  } else if (action === 'log') {
    const msg = process.argv.slice(3).join(' ');
    if (!msg) { console.error('Usage: save-digest.js log <operation> <summary>'); process.exit(1); }
    const [op, ...rest] = msg.split(' ');
    appendToLog(op, rest.join(' '));
    console.log(JSON.stringify({ status: 'ok', action: 'log' }));
  } else if (action === 'journal') {
    const msg = process.argv.slice(3).join(' ');
    if (!msg) { console.error('Usage: save-digest.js journal <narrative>'); process.exit(1); }
    appendToJournal(msg);
    console.log(JSON.stringify({ status: 'ok', action: 'journal' }));
  } else if (action === 'learning') {
    const msg = process.argv.slice(3).join(' ');
    if (!msg) { console.error('Usage: save-digest.js learning <insight>'); process.exit(1); }
    appendToLearnings(msg);
    console.log(JSON.stringify({ status: 'ok', action: 'learning' }));
  } else {
    console.log('Usage: save-digest.js [init|rebuild-index|stats|save-state|validate|scrape-account|batch-info|log|journal|learning]');
  }
}

module.exports = {
  loadState, saveState, patchState, markSeen,
  saveRawTweets, saveRawPapers,
  loadRawTweets, loadRawPapers, getPaperPdfDir, paperPdfExists,
  getRotationBatch, getPaperSources, getExtraSources,
  wikiPageExists, readWikiPage, writeWikiPage,
  appendToDailyDigest, appendToLog, appendToJournal, appendToLearnings,
  rebuildIndex, computeWikiStats,
  listWikiPages, slugify, today, ensureDirs, validateConfig,
  atomicWrite, safeJsonParse, defaultState,
  ROOT, RAW_DIR, WIKI_DIR, STATE_FILE
};
