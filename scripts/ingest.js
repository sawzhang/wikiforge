#!/usr/bin/env node

// Universal ingest API for cross-agent writeback to knowledge-base.
// Any agent can call this to write data into the knowledge base.
//
// Usage:
//   node scripts/ingest.js raw <domain> <source> < data.json
//   node scripts/ingest.js wiki <type> <slug> <content>
//   node scripts/ingest.js append <type> <slug> <content>
//   node scripts/ingest.js digest <content>
//   node scripts/ingest.js log <operation> <summary>
//   node scripts/ingest.js signal <agent> <type> <message>
//
// Examples:
//   echo '{"trades":[...]}' | node scripts/ingest.js raw investing tigerFinTech
//   node scripts/ingest.js wiki coffee starbucks-digital "# Starbucks Digital\n\n..."
//   node scripts/ingest.js append investing market-notes "### 2026-04-08\n- TSLA put sold..."
//   node scripts/ingest.js digest "tigerFinTech: Sold TSLA $200 put, 0.3 delta, 14 DTE"
//   node scripts/ingest.js signal tigerFinTech trade "Sold TSLA put at $200, premium $3.50"

const fs = require('fs');
const path = require('path');
const {
  atomicWrite, slugify, today, appendToDailyDigest, appendToLog,
  writeWikiPage, readWikiPage,
  RAW_DIR, WIKI_DIR
} = require('./save-digest.js');

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

// Ingest raw data from an external agent into raw/{domain}/{date}/
function ingestRaw(domain, source, data) {
  const dir = path.join(RAW_DIR, domain, today());
  fs.mkdirSync(dir, { recursive: true });
  const filename = `${slugify(source)}-${timestamp()}.json`;
  const filepath = path.join(dir, filename);
  atomicWrite(filepath, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  appendToLog('ingest', `raw/${domain}/${filename} from ${source}`);
  return { filepath, domain, source };
}

// Write or overwrite a wiki page
function ingestWikiPage(type, slug, content) {
  const filepath = writeWikiPage(type, slugify(slug), content);
  appendToLog('ingest', `wiki/${type}/${slugify(slug)}.md created/updated`);
  return { filepath };
}

// Append content to an existing wiki page (or create with header if missing)
function appendToWikiPage(type, slug, content) {
  const s = slugify(slug);
  const existing = readWikiPage(type, s);
  if (existing) {
    const updated = existing + '\n\n' + content;
    const filepath = writeWikiPage(type, s, updated);
    appendToLog('ingest', `wiki/${type}/${s}.md appended`);
    return { filepath, action: 'appended' };
  } else {
    const title = slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const newContent = `# ${title}\n\n${content}`;
    const filepath = writeWikiPage(type, s, newContent);
    appendToLog('ingest', `wiki/${type}/${s}.md created`);
    return { filepath, action: 'created' };
  }
}

// Signal: an agent sends a structured signal to the knowledge base
// Signals are appended to daily digest + logged, and optionally written to relevant wiki pages
function ingestSignal(agent, signalType, message) {
  const entry = `**[${agent}]** _${signalType}_: ${message}`;
  appendToDailyDigest(entry);
  appendToLog('signal', `${agent}/${signalType}: ${message.slice(0, 80)}`);
  return { agent, signalType, logged: true };
}

// CLI
if (require.main === module) {
  const action = process.argv[2];

  if (action === 'raw') {
    const domain = process.argv[3];
    const source = process.argv[4];
    if (!domain || !source) {
      console.error('Usage: ingest.js raw <domain> <source> < data.json');
      process.exit(1);
    }
    let data = '';
    if (!process.stdin.isTTY) {
      data = fs.readFileSync('/dev/stdin', 'utf-8');
    } else {
      data = process.argv.slice(5).join(' ') || '{}';
    }
    const result = ingestRaw(domain, source, data);
    console.log(JSON.stringify({ status: 'ok', ...result }));

  } else if (action === 'wiki') {
    const type = process.argv[3];
    const slug = process.argv[4];
    const content = process.argv.slice(5).join(' ');
    if (!type || !slug || !content) {
      console.error('Usage: ingest.js wiki <type> <slug> <content>');
      process.exit(1);
    }
    const result = ingestWikiPage(type, slug, content);
    console.log(JSON.stringify({ status: 'ok', ...result }));

  } else if (action === 'append') {
    const type = process.argv[3];
    const slug = process.argv[4];
    const content = process.argv.slice(5).join(' ');
    if (!type || !slug || !content) {
      console.error('Usage: ingest.js append <type> <slug> <content>');
      process.exit(1);
    }
    const result = appendToWikiPage(type, slug, content);
    console.log(JSON.stringify({ status: 'ok', ...result }));

  } else if (action === 'digest') {
    const content = process.argv.slice(3).join(' ');
    if (!content) {
      console.error('Usage: ingest.js digest <content>');
      process.exit(1);
    }
    appendToDailyDigest(content);
    appendToLog('ingest', `daily digest appended`);
    console.log(JSON.stringify({ status: 'ok', action: 'digest' }));

  } else if (action === 'log') {
    const op = process.argv[3];
    const summary = process.argv.slice(4).join(' ');
    if (!op || !summary) {
      console.error('Usage: ingest.js log <operation> <summary>');
      process.exit(1);
    }
    appendToLog(op, summary);
    console.log(JSON.stringify({ status: 'ok', action: 'log' }));

  } else if (action === 'signal') {
    const agent = process.argv[3];
    const signalType = process.argv[4];
    const message = process.argv.slice(5).join(' ');
    if (!agent || !signalType || !message) {
      console.error('Usage: ingest.js signal <agent> <type> <message>');
      process.exit(1);
    }
    const result = ingestSignal(agent, signalType, message);
    console.log(JSON.stringify({ status: 'ok', ...result }));

  } else {
    console.log(`Usage: ingest.js <action> [args]

Actions:
  raw <domain> <source>        Ingest raw JSON data (pipe via stdin)
  wiki <type> <slug> <content> Create/overwrite a wiki page
  append <type> <slug> <text>  Append to existing wiki page (or create)
  digest <content>             Append to today's daily digest
  log <operation> <summary>    Append to wiki/log.md
  signal <agent> <type> <msg>  Agent sends structured signal (logged + digest)

Domains: investing, coffee, ai, reflection, content-log
Wiki types: companies, concepts, people, coffee, investing, reflection, content-log, timeline`);
  }
}

module.exports = { ingestRaw, ingestWikiPage, appendToWikiPage, ingestSignal };
