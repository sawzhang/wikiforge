#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'raw');
const WIKI_DAILY = path.join(ROOT, 'wiki', '_daily');
const ARCHIVE_RAW = path.join(RAW_DIR, 'archive');
const ARCHIVE_DAILY = path.join(WIKI_DAILY, 'archive');
const DRY_RUN = process.argv.includes('--dry-run');
const CUTOFF = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

const isOldDate = name => { const d = new Date(name); return !isNaN(d) && d < CUTOFF; };

function dirSizeMB(p) {
  try { return parseInt(execSync(`du -sm "${p}"`, { encoding: 'utf8' }).split('\t')[0]) || 0; }
  catch { return 0; }
}

function archiveDateDirs(srcDir, label) {
  if (!fs.existsSync(srcDir)) return { count: 0, freed: 0 };
  let count = 0, freed = 0;
  for (const entry of fs.readdirSync(srcDir).filter(e => isOldDate(e))) {
    const entryPath = path.join(srcDir, entry);
    if (!fs.statSync(entryPath).isDirectory()) continue;
    const tarPath = path.join(ARCHIVE_RAW, `${label}-${entry.slice(0, 7)}.tar.gz`);
    freed += dirSizeMB(entryPath);
    if (DRY_RUN) {
      console.log(`[dry-run] would compress ${entryPath} → ${tarPath}`);
    } else {
      fs.mkdirSync(ARCHIVE_RAW, { recursive: true });
      const flag = fs.existsSync(tarPath) ? '-rzf' : '-czf';
      execSync(`tar ${flag} "${tarPath}" -C "${srcDir}" "${entry}"`);
      fs.rmSync(entryPath, { recursive: true });
    }
    count++;
  }
  return { count, freed };
}

function archiveDailyDigests() {
  if (!fs.existsSync(WIKI_DAILY)) return { count: 0 };
  let count = 0;
  for (const entry of fs.readdirSync(WIKI_DAILY).filter(e => e.endsWith('.md') && isOldDate(e.slice(0, -3)))) {
    const src = path.join(WIKI_DAILY, entry);
    if (DRY_RUN) {
      console.log(`[dry-run] would move ${src} → ${path.join(ARCHIVE_DAILY, entry)}`);
    } else {
      fs.mkdirSync(ARCHIVE_DAILY, { recursive: true });
      fs.renameSync(src, path.join(ARCHIVE_DAILY, entry));
    }
    count++;
  }
  return { count };
}

const tweets = archiveDateDirs(path.join(RAW_DIR, 'tweets'), 'tweets');
const papers = archiveDateDirs(path.join(RAW_DIR, 'papers'), 'papers');
const daily = archiveDailyDigests();

const result = {
  status: 'ok',
  archived: { tweetDirs: tweets.count, paperDirs: papers.count, dailyDigests: daily.count },
  freedMB: tweets.freed + papers.freed,
};
if (DRY_RUN) result.dryRun = true;
console.log(JSON.stringify(result, null, 2));
