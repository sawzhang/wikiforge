#!/usr/bin/env node

// Full scrape+compile cycle orchestrator.
// This is the deterministic glue that used to live inside the giant /loop prompt:
//   validate → twitter → papers → extras → compile (MiniMax) → index → state++ → log/journal
// Importable as runCycle(opts) by the daemon, or runnable standalone via CLI.

const fs = require('fs');
const path = require('path');
const { execSync, execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const sd = require('./save-digest.js');

// --- tiny .env loader (no dotenv dependency) ---
function loadEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return {};
  const out = {};
  for (const line of fs.readFileSync(envPath, 'utf-8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function loadDaemonConfig() {
  const p = path.join(ROOT, 'config', 'daemon.json');
  return sd.safeJsonParse(fs.readFileSync(p, 'utf-8'), {});
}

function loadSources() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'sources.json'), 'utf-8'));
}

function sleep(ms) {
  // synchronous sleep to keep the cycle sequential (anti-detection pacing)
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { execSync('sleep 0.05'); } catch {}
  }
}

function randDelay(min, max) {
  return Math.floor((min + Math.random() * (max - min)) * 1000);
}

// --- PART 1: Twitter via bb-browser ---
function scrapeTwitter(log) {
  const config = loadSources();
  const state = sd.loadState();
  const batch = sd.getRotationBatch(config, state.currentRotation);
  const anti = sd.safeJsonParse(fs.readFileSync(path.join(ROOT, 'config', 'config.json'), 'utf-8'), {}).antiDetection || {};
  const minD = anti.minDelaySeconds || 4;
  const maxD = anti.maxDelaySeconds || 12;
  const cap = anti.maxAccountsPerCycle || 10;

  const handles = batch.accounts.map(a => a.handle).slice(0, cap);
  log(`twitter: rotation ${state.currentRotation} (${batch.category}), ${handles.length} accounts`);

  const result = { category: batch.category, scraped: 0, newTweets: 0, errors: 0, loginExpired: false };
  let processed = 0;

  for (const handle of handles) {
    try {
      const raw = execSync(`bb-browser site twitter/tweets ${handle} 10`, { encoding: 'utf-8', timeout: 45000 });
      const data = sd.safeJsonParse(raw, null);
      if (!data) { result.errors++; log(`  ${handle}: bad JSON`); continue; }
      const fresh = sd.loadState();
      const saved = sd.saveRawTweets(handle, data, fresh.seenTweets);
      const newIds = (data.tweets || []).map(t => t.id);
      sd.markSeen(fresh, newIds, null);
      sd.patchState({ seenTweets: fresh.seenTweets });
      result.scraped++;
      result.newTweets += saved.newCount || 0;
      log(`  ${handle}: +${saved.newCount} new (${saved.deduped} dup)`);
    } catch (e) {
      const msg = e.message || '';
      if (msg.includes('ct0')) {
        result.loginExpired = true;
        log(`  ${handle}: NO ct0 — Twitter login expired, aborting Twitter`);
        break;
      }
      result.errors++;
      log(`  ${handle}: error ${msg.slice(0, 80)}`);
    }
    if (++processed < handles.length) sleep(randDelay(minD, maxD));
  }
  return result;
}

// --- PART 2: Papers via arXiv Atom API (curl, no Chrome) ---
function fetchPapers(log, daemonCfg, env) {
  const config = loadSources();
  const state = sd.loadState();
  const sources = sd.getPaperSources(config, state.scrapeCount);
  const filterKw = (config.papers.filter_keywords || []).map(k => k.toLowerCase());
  const maxResults = daemonCfg.papers?.maxResultsPerSource || 20;
  const proxy = daemonCfg.proxy ? `-x ${daemonCfg.proxy}` : '';
  const result = { sources: 0, newPapers: 0, pdfs: 0, errors: 0 };

  for (const src of sources) {
    if (src.type !== 'arxiv_listing') { log(`  skip ${src.name} (type ${src.type})`); continue; }
    try {
      // arxiv redirects http→https (301); -L follows it. Must be https or we get an empty body.
      const url = `https://export.arxiv.org/api/query?search_query=cat:${src.category}&start=0&max_results=${maxResults}&sortBy=submittedDate&sortOrder=descending`;
      const xml = execSync(`curl -sL ${proxy} --max-time 40 "${url}"`, { encoding: 'utf-8', timeout: 50000 });
      const entries = parseArxiv(xml);
      const fresh = sd.loadState();
      const kept = entries.filter(p => {
        if (fresh.seenPapers[p.id]) return false;
        const hay = (p.title + ' ' + p.summary).toLowerCase();
        return filterKw.length === 0 || filterKw.some(k => hay.includes(k));
      });
      if (kept.length === 0) { log(`  ${src.name}: 0 new (after dedup+filter)`); result.sources++; continue; }

      const saved = sd.saveRawPapers(src.name, { source: src.name, category: src.category, papers: kept }, fresh.seenPapers);
      sd.markSeen(fresh, null, kept.map(p => p.id));
      sd.patchState({ seenPapers: fresh.seenPapers });
      result.newPapers += saved.newCount;
      result.sources++;
      log(`  ${src.name}: +${saved.newCount} papers`);

      if (daemonCfg.papers?.downloadPdfs) {
        const pdfDir = sd.getPaperPdfDir();
        for (const p of kept) {
          if (sd.paperPdfExists(p.id)) continue;
          try {
            execSync(`curl -sL ${proxy} --max-time 60 -o "${path.join(pdfDir, p.id + '.pdf')}" "https://arxiv.org/pdf/${p.id}"`, { timeout: 70000 });
            result.pdfs++;
          } catch { /* skip failed pdf */ }
          sleep(randDelay(1, 3));
        }
      }
    } catch (e) {
      result.errors++;
      log(`  ${src.name}: error ${(e.message || '').slice(0, 80)}`);
    }
  }
  return result;
}

function parseArxiv(xml) {
  const entries = [];
  const blocks = xml.split('<entry>').slice(1);
  for (const b of blocks) {
    const idUrl = (b.match(/<id>(.*?)<\/id>/s) || [])[1] || '';
    const idm = idUrl.match(/abs\/([0-9.]+)(v\d+)?/);
    if (!idm) continue;
    const id = idm[1];
    const title = ((b.match(/<title>(.*?)<\/title>/s) || [])[1] || '').replace(/\s+/g, ' ').trim();
    const summary = ((b.match(/<summary>(.*?)<\/summary>/s) || [])[1] || '').replace(/\s+/g, ' ').trim();
    const published = (b.match(/<published>(.*?)<\/published>/s) || [])[1] || '';
    const authors = [...b.matchAll(/<name>(.*?)<\/name>/g)].map(m => m[1]);
    entries.push({ id, title, summary, published, authors, url: `http://arxiv.org/abs/${id}` });
  }
  return entries;
}

// --- PART 2.5: Extra sources (RSS / YouTube / Xiaohongshu) ---
function fetchExtras(log, daemonCfg) {
  const state = sd.loadState();
  const extras = sd.getExtraSources(state.scrapeCount);
  const result = { ran: [], skipped: [] };
  if (extras.length === 0) { log('extras: none this cycle'); return result; }
  log(`extras: ${extras.join(', ')}`);

  const run = (label, cmds) => {
    try {
      for (const c of cmds) execSync(c, { cwd: ROOT, encoding: 'utf-8', timeout: 180000, stdio: 'pipe' });
      result.ran.push(label);
      log(`  ${label}: ok`);
    } catch (e) {
      result.skipped.push(label);
      log(`  ${label}: failed ${(e.message || '').slice(0, 60)}`);
    }
  };

  if (extras.includes('rss')) run('rss', [
    'node scripts/fetch-rss.js coffee_media',
    'node scripts/fetch-rss.js china_fb',
    'node scripts/fetch-rss.js coffee_tech',
  ]);
  if (extras.includes('youtube')) run('youtube', [
    'node scripts/fetch-youtube.js coffee',
    'node scripts/fetch-youtube.js coffee_tech',
  ]);
  // XHS gate: MCP must be (a) healthy AND (b) logged in. A non-empty /health is
  // not enough — the MCP stays "healthy" after the XHS session expires, which is
  // exactly how XHS scraping silently died before. We check login explicitly and
  // log a distinct "needs re-login" so the recurring logout is visible.
  const xhsReady = () => {
    try {
      const body = execSync('curl -s --max-time 4 http://localhost:18060/health', { timeout: 6000, encoding: 'utf-8' });
      if (body.trim().length === 0) { log('  xiaohongshu/products: MCP unreachable, skipped'); return false; }
      const st = execSync('curl -s --max-time 8 http://localhost:18060/api/v1/login/status', { timeout: 10000, encoding: 'utf-8' });
      const loggedIn = (sd.safeJsonParse(st, {}).data || {}).is_logged_in === true;
      if (!loggedIn) log('  xiaohongshu/products: MCP LOGGED OUT — scan QR to re-login (go run . -headless false → /api/v1/login/qrcode)');
      return loggedIn;
    } catch { log('  xiaohongshu/products: health/login check failed, skipped'); return false; }
  };

  // run() uses execSync, which throws on a script's non-zero exit → lands in
  // skipped + logs "failed", so MCP failures are surfaced, never silent.
  if (extras.includes('xiaohongshu')) {
    if (xhsReady()) run('xiaohongshu', ['node scripts/fetch-xiaohongshu.js']);
    else result.skipped.push('xiaohongshu');
  }
  // Proactive new-product discovery: auto-finds new drinks from coffee/tea brands
  // on XHS, records them to state-products.json + writes wiki pages. This is what
  // surfaces things like 瑞幸 苹果茉莉 without anyone asking.
  if (extras.includes('products')) {
    if (xhsReady()) run('products', [
      'node scripts/product-intel.js discover',     // find new-product candidates → state
      'node scripts/product-intel.js promote',      // auto-add high-confidence ones to tracked keywords
      'node scripts/product-intel.js enrich 2',     // collect+score+page the top-2 unscored real products
      'node scripts/product-intel.js report',       // regenerate coffee/product-report ranking page
    ]);
    else result.skipped.push('products');
  }
  // Standalone weekly report refresh (reads state-products.json, no XHS needed).
  if (extras.includes('products-report')) run('products-report', ['node scripts/product-intel.js report']);
  if (extras.includes('discover')) run('discover', ['node scripts/discover-accounts.js']);
  return result;
}

// --- PART 3: Compile via claude -p routed to MiniMax ---
function compile(log, daemonCfg, env) {
  if (!daemonCfg.compile?.enabled) { log('compile: disabled in config'); return { ran: false }; }
  const key = env.MINIMAX_API_KEY;
  if (!key) { log('compile: MINIMAX_API_KEY missing in .env, skipped'); return { ran: false, error: 'no_key' }; }

  const date = sd.today();
  const prompt = [
    `You are the headless compile step of a personal knowledge base. Today is ${date}.`,
    `Compile newly scraped raw data into the wiki. Work autonomously, then stop.`,
    ``,
    `1. Run: node scripts/compile.js plan ${date}`,
    `2. Read wiki/_index.md, wiki/_learnings.md, wiki/_journal.md (tail) for context.`,
    `3. For each entry in the plan's pagesToUpdate: read the existing wiki/{type}/{slug}.md and append new data under a dated "### ${date}" section (never rewrite). Create pages in suggestedNewPages with 3+ mentions. Use [[type/slug]] backlinks.`,
    `4. Contradiction check: if new data conflicts with an existing claim, run node scripts/check-contradictions.js log "..." and add a "> ⚠️ Updated:" note.`,
    `5. Update wiki/_daily/${date}.md aggregating today's findings by topic with backlinks.`,
    `6. Run: node scripts/save-digest.js rebuild-index && node scripts/search-index.js build`,
    `7. Run: node scripts/save-digest.js log compile "<n> pages updated, <n> new, <n> papers"`,
    `8. Run: node scripts/save-digest.js journal "<short narrative of what was compiled and any surprises>"`,
    `Follow wiki page conventions in CLAUDE.md. Append-only. Be concise.`,
  ].join('\n');

  const timeoutMs = (daemonCfg.compile.timeoutMinutes || 20) * 60 * 1000;
  log(`compile: invoking claude -p via MiniMax (${env.MINIMAX_MODEL || 'MiniMax-M3'}), timeout ${daemonCfg.compile.timeoutMinutes}m`);

  const childEnv = {
    ...process.env,
    ANTHROPIC_BASE_URL: env.MINIMAX_BASE_URL || 'https://api.minimaxi.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: key,
    ANTHROPIC_MODEL: env.MINIMAX_MODEL || 'MiniMax-M3',
    ANTHROPIC_API_KEY: '',
  };

  const r = spawnSync('claude', [
    '-p', prompt,
    '--dangerously-skip-permissions',
    '--model', env.MINIMAX_MODEL || 'MiniMax-M3',
  ], { cwd: ROOT, env: childEnv, encoding: 'utf-8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });

  if (r.status === 0) {
    log('compile: done');
    return { ran: true, ok: true };
  }
  const err = (r.stderr || r.error?.message || '').slice(0, 300);
  log(`compile: claude exited ${r.status} — ${err}`);
  return { ran: true, ok: false, error: err };
}

// --- Orchestration ---
function runCycle(opts = {}) {
  const env = loadEnv();
  const daemonCfg = loadDaemonConfig();
  const jobs = { ...daemonCfg.jobs, ...(opts.jobs || {}) };
  const lines = [];
  const log = (m) => { const s = `[cycle] ${m}`; lines.push(s); (opts.log || console.log)(s); };

  sd.ensureDirs();
  const started = new Date().toISOString();
  log(`start ${started}`);

  const errors = sd.validateConfig();
  if (errors.length) { log(`validate FAILED: ${errors.join('; ')}`); return { ok: false, errors, log: lines }; }

  const report = { startedAt: started, twitter: null, papers: null, extras: null, compile: null };

  if (jobs.twitter !== false) report.twitter = scrapeTwitter(log);
  else log('twitter: skipped');

  if (jobs.papers !== false) report.papers = fetchPapers(log, daemonCfg, env);
  else log('papers: skipped');

  if (jobs.extras !== false) report.extras = fetchExtras(log, daemonCfg);
  else log('extras: skipped');

  if (jobs.compile !== false) report.compile = compile(log, daemonCfg, env);
  else log('compile: skipped');

  // Always rebuild index + search (cheap, keeps wiki coherent even if compile skipped)
  try {
    execSync('node scripts/save-digest.js rebuild-index', { cwd: ROOT, timeout: 30000 });
    execSync('node scripts/search-index.js build', { cwd: ROOT, timeout: 60000 });
    log('index: rebuilt');
  } catch (e) { log(`index: rebuild failed ${(e.message || '').slice(0, 60)}`); }

  // Bilingual: translate pages updated this cycle to Chinese (incremental — `stale`
  // only re-translates pages whose .md is newer than their .zh.md, so this is cheap).
  if (daemonCfg.bilingual !== false && report.compile?.ran) {
    try {
      execSync('node scripts/translate.js stale', { cwd: ROOT, timeout: 600000, stdio: 'pipe' });
      log('translate: zh updated');
    } catch (e) { log(`translate: failed ${(e.message || '').slice(0, 60)}`); }
  }

  // Advance rotation + scrapeCount
  const state = sd.loadState();
  state.scrapeCount = (state.scrapeCount || 0) + 1;
  state.currentRotation = (state.currentRotation || 0) + 1;
  state.lastRun = new Date().toISOString();
  state.lastRunAt = Date.now();
  sd.saveState(state);
  log(`state: scrapeCount=${state.scrapeCount} rotation=${state.currentRotation}`);

  const summary = [
    report.twitter ? `tw +${report.twitter.newTweets}` : null,
    report.papers ? `papers +${report.papers.newPapers}/${report.papers.pdfs}pdf` : null,
    report.extras?.ran.length ? `extras ${report.extras.ran.join('/')}` : null,
    report.compile?.ran ? (report.compile.ok ? 'compiled' : 'compile-failed') : null,
  ].filter(Boolean).join(', ');
  sd.appendToLog('cycle', summary || 'no new data');
  log(`done — ${summary || 'no new data'}`);

  return { ok: true, report, summary, log: lines };
}

module.exports = { runCycle };

// --- CLI ---
if (require.main === module) {
  const args = process.argv.slice(2);
  const opts = {};
  if (args.includes('--no-compile')) opts.jobs = { ...opts.jobs, compile: false };
  if (args.includes('--twitter-only')) opts.jobs = { twitter: true, papers: false, extras: false, compile: false };
  if (args.includes('--papers-only')) opts.jobs = { twitter: false, papers: true, extras: false, compile: false };
  const res = runCycle(opts);
  process.exit(res.ok ? 0 : 1);
}
