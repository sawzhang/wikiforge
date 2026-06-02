#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { loadRawPapers, getPaperPdfDir, atomicWrite } = require('./save-digest.js');

const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'raw');

function today() {
  return new Date().toISOString().slice(0, 10);
}

function hasPdftotext() {
  try {
    execSync('which pdftotext', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function extractPdfText(pdfPath) {
  try {
    const text = execSync(`pdftotext -l 3 "${pdfPath}" -`, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    return text.slice(0, 2000);
  } catch {
    return null;
  }
}

function main() {
  const date = process.argv[2] || today();
  const paperDir = path.join(RAW_DIR, 'papers', date);
  const pdfDir = path.join(paperDir, 'pdfs');

  const rawFiles = loadRawPapers(date);
  const pdftextAvailable = hasPdftotext();

  const seen = new Set();
  const results = [];
  let withPdf = 0;
  let skippedNoPdf = 0;

  for (const file of rawFiles) {
    if (file.file === 'extracted.json') continue;
    const papers = file.papers || [];
    for (const paper of papers) {
      if (!paper.id || seen.has(paper.id)) continue;
      seen.add(paper.id);

      const pdfPath = path.join(pdfDir, `${paper.id}.pdf`);
      const hasPdf = fs.existsSync(pdfPath);

      let pdfFirstPages = null;
      if (hasPdf && pdftextAvailable) {
        pdfFirstPages = extractPdfText(pdfPath);
      }

      if (hasPdf) withPdf++; else skippedNoPdf++;

      results.push({
        id: paper.id,
        title: paper.title || '',
        authors: paper.authors || [],
        abstract: paper.abstract || '',
        pdfFirstPages,
        hasPdf
      });
    }
  }

  const output = { date, papers: results };
  const outPath = path.join(paperDir, 'extracted.json');
  fs.mkdirSync(paperDir, { recursive: true });
  atomicWrite(outPath, JSON.stringify(output, null, 2));

  console.log(JSON.stringify({ status: 'ok', date, processed: results.length, withPdf, skippedNoPdf }));
}

main();
