#!/usr/bin/env node

// Knowledge-base daemon: self-managing long-running process with built-in cron.
// No launchd / nohup needed — the daemon detaches from the terminal and supervises
// itself in code. Three roles (selected via KB_DAEMON_ROLE / flags):
//
//   bootstrap   `node scripts/daemon.js`         → detach a supervisor, write pid, exit
//   supervisor  KB_DAEMON_ROLE=supervisor        → respawn the worker if it ever crashes
//   worker      KB_DAEMON_ROLE=worker | -f       → cron schedule + health endpoint
//
// Mirrors the tigerFinTech APScheduler pattern: overrun protection, graceful
// shutdown, cycleCount/errorCount/lastCycle tracking, health endpoint — plus
// crash auto-restart and terminal-detachment handled entirely in Node.

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const sd = require('./save-digest.js');

const CONFIG = sd.safeJsonParse(fs.readFileSync(path.join(ROOT, 'config', 'daemon.json'), 'utf-8'), {});
const PID_FILE = path.join(ROOT, 'daemon.pid');
const LOG_DIR = path.join(ROOT, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });

const ROLE = process.env.KB_DAEMON_ROLE
  || (process.argv.includes('-f') || process.argv.includes('--foreground') ? 'worker' : 'bootstrap');

// --- structured logging ---
function logFile() {
  return path.join(LOG_DIR, `daemon-${new Date().toISOString().slice(0, 10)}.log`);
}
function log(msg) {
  const line = `${new Date().toISOString()} [${ROLE}] ${msg}\n`;
  process.stdout.write(line);
  try { fs.appendFileSync(logFile(), line); } catch {}
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function readPid() {
  try { return parseInt(fs.readFileSync(PID_FILE, 'utf-8').trim(), 10); } catch { return null; }
}

// ============================================================================
// ROLE: bootstrap — detach a supervisor from the terminal, then exit.
// ============================================================================
function runBootstrap() {
  const existing = readPid();
  if (existing && pidAlive(existing)) {
    console.log(`already running (pid ${existing})`);
    process.exit(0);
  }
  const out = fs.openSync(path.join(LOG_DIR, 'daemon-stdout.log'), 'a');
  const child = spawn(process.execPath, [__filename], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', out, out],
    env: { ...process.env, KB_DAEMON_ROLE: 'supervisor' },
  });
  fs.writeFileSync(PID_FILE, String(child.pid));
  child.unref();
  console.log(`daemon started (supervisor pid ${child.pid})`);
  process.exit(0);
}

// ============================================================================
// ROLE: supervisor — keep a worker alive, restart on crash with backoff.
// ============================================================================
function runSupervisor() {
  fs.writeFileSync(PID_FILE, String(process.pid));
  log(`supervisor up pid=${process.pid}`);

  let worker = null;
  let shuttingDown = false;
  let restarts = 0;
  let lastSpawn = 0;

  function spawnWorker() {
    lastSpawn = Date.now();
    worker = spawn(process.execPath, [__filename], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, KB_DAEMON_ROLE: 'worker' },
    });
    log(`worker spawned pid=${worker.pid}`);
    worker.on('exit', (code, sig) => {
      if (shuttingDown) { log('worker exited during shutdown'); finish(); return; }
      const ranMs = Date.now() - lastSpawn;
      if (ranMs > 60000) restarts = 0; // stable run resets backoff
      restarts++;
      const backoff = Math.min(30000, 1000 * 2 ** restarts);
      log(`worker exited (code=${code} sig=${sig}) after ${Math.round(ranMs / 1000)}s — restarting in ${backoff}ms (#${restarts})`);
      setTimeout(() => { if (!shuttingDown) spawnWorker(); }, backoff);
    });
  }

  function finish() {
    try { fs.unlinkSync(PID_FILE); } catch {}
    log('supervisor stopped.');
    process.exit(0);
  }

  function shutdown(sig) {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`received ${sig}, forwarding to worker...`);
    if (worker && !worker.killed) {
      worker.kill('SIGTERM');
      setTimeout(() => { if (worker && !worker.killed) { worker.kill('SIGKILL'); } finish(); }, 32000);
    } else finish();
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  spawnWorker();
}

// ============================================================================
// ROLE: worker — the actual cron schedule + health endpoint.
// ============================================================================
function runWorker() {
  const { Cron } = require('croner');
  const { runCycle } = require('./cycle.js');

  const dstate = {
    startedAt: new Date().toISOString(),
    running: false,
    cycleCount: 0,
    errorCount: 0,
    lastCycleAt: null,
    lastCycleMs: null,
    lastSummary: null,
    lastError: null,
  };

  function runOneCycle(trigger) {
    if (dstate.running) { log(`skip: cycle already running (overrun protection), trigger=${trigger}`); return; }
    dstate.running = true;
    const t0 = Date.now();
    log(`cycle start (trigger=${trigger})`);
    try {
      const res = runCycle({ log });
      dstate.cycleCount++;
      dstate.lastSummary = res.summary || (res.ok ? 'ok' : 'failed');
      if (!res.ok) { dstate.errorCount++; dstate.lastError = (res.errors || []).join('; '); }
    } catch (e) {
      dstate.errorCount++;
      dstate.lastError = (e.message || String(e)).slice(0, 300);
      log(`cycle ERROR: ${dstate.lastError}`);
    } finally {
      dstate.running = false;
      dstate.lastCycleAt = new Date().toISOString();
      dstate.lastCycleMs = Date.now() - t0;
      log(`cycle end (${dstate.lastCycleMs}ms) — ${dstate.lastSummary}`);
    }
  }

  // never let a stray async error kill the worker; the supervisor would just
  // respawn it anyway, but staying up avoids a wasted restart cycle.
  process.on('uncaughtException', (e) => log(`uncaughtException: ${(e.stack || e.message || e).toString().slice(0, 300)}`));
  process.on('unhandledRejection', (e) => log(`unhandledRejection: ${(e && (e.stack || e.message) || e).toString().slice(0, 300)}`));

  const cronExpr = CONFIG.schedule?.cron || '0 * * * *';
  const tz = CONFIG.schedule?.timezone || 'Asia/Shanghai';
  const job = new Cron(cronExpr, { timezone: tz, protect: true, name: 'kb-cycle' }, () => runOneCycle('cron'));

  function healthPayload() {
    const lastMs = dstate.lastCycleAt ? Date.now() - new Date(dstate.lastCycleAt).getTime() : null;
    return {
      status: 'ok',
      role: 'worker',
      pid: process.pid,
      ppid: process.ppid,
      startedAt: dstate.startedAt,
      cron: cronExpr,
      timezone: tz,
      running: dstate.running,
      cycleCount: dstate.cycleCount,
      errorCount: dstate.errorCount,
      lastCycleAt: dstate.lastCycleAt,
      lastCycleMs: dstate.lastCycleMs,
      lastSummary: dstate.lastSummary,
      lastError: dstate.lastError,
      nextRun: job.nextRun() ? job.nextRun().toISOString() : null,
      msSinceLastCycle: lastMs,
    };
  }

  let server = null;
  const port = CONFIG.health?.port;
  if (port) {
    server = http.createServer((req, res) => {
      if (req.url === '/health' || req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(healthPayload(), null, 2));
      } else if (req.url === '/run') {
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'triggered' }));
        setImmediate(() => runOneCycle('manual'));
      } else { res.writeHead(404); res.end('not found'); }
    });
    server.on('error', (e) => log(`health server error: ${e.message}`));
    server.listen(port, '127.0.0.1', () => log(`health endpoint on http://127.0.0.1:${port}/health`));
  }

  // worker graceful shutdown: stop cron, drain in-flight cycle (≤30s), exit clean.
  let shuttingDown = false;
  function shutdown(sig) {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`received ${sig}, shutting down gracefully...`);
    job.stop();
    if (server) server.close();
    const finish = () => { log('worker stopped.'); process.exit(0); };
    if (dstate.running) {
      log('waiting for in-flight cycle (max 30s)...');
      const deadline = Date.now() + 30000;
      const iv = setInterval(() => { if (!dstate.running || Date.now() > deadline) { clearInterval(iv); finish(); } }, 500);
    } else finish();
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  log(`worker started pid=${process.pid} cron="${cronExpr}" tz=${tz}`);
  log(`next run: ${job.nextRun() ? job.nextRun().toISOString() : 'n/a'}`);
  if (CONFIG.runOnStart) { log('runOnStart=true → running initial cycle'); setImmediate(() => runOneCycle('startup')); }
}

// --- dispatch ---
if (ROLE === 'bootstrap') runBootstrap();
else if (ROLE === 'supervisor') runSupervisor();
else runWorker();
