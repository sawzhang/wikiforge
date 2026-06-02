#!/usr/bin/env node

// Contradiction detection for knowledge-base.
// Extracts factual claims from wiki pages (numbers, prices, dates, comparisons)
// so the LLM can compare new data against them during compile.
//
// Usage:
//   node scripts/check-contradictions.js extract [type/slug]  # extract claims from page(s)
//   node scripts/check-contradictions.js all                   # extract all claims across wiki
//   node scripts/check-contradictions.js log <claim>            # log a detected contradiction
//
// The LLM uses this during compile: extract claims from pages being updated,
// compare with incoming data, flag any conflicts.

const fs = require('fs');
const path = require('path');
const { WIKI_DIR, atomicWrite, today, appendToLog, readWikiPage, listWikiPages } = require('./save-digest.js');

const CONTRADICTIONS_FILE = path.join(WIKI_DIR, '_contradictions.md');

// Extract lines that look like factual claims (contain numbers, prices, dates, comparisons)
function extractClaims(content, source) {
  const lines = content.split('\n');
  const claims = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith('>') || line.startsWith('- [')) continue;

    const hasNumber = /\$[\d,.]+|\d+[%％]|\d+\.\d+|US\$|¥|€|\d{4}-\d{2}-\d{2}|\d+[KkMmBb]\b|\d+万|\d+亿/.test(line);
    const hasComparison = /highest|lowest|first|largest|most|record|surpass|exceed|decline|drop|rise|increase|grow|fall|最高|最低|第一|超过|下降|上升|增长/.test(line);
    const hasFactualVerb = /is now|has reached|was announced|launched|released|acquired|raised|valued at|reported|currently|as of/.test(line);

    if (hasNumber || hasComparison || hasFactualVerb) {
      // Find the date context (nearest ### header above)
      let dateContext = '';
      for (let j = i - 1; j >= 0; j--) {
        const prev = lines[j].trim();
        if (/^###\s*\d{4}-\d{2}-\d{2}/.test(prev)) {
          dateContext = prev.replace(/^###\s*/, '').trim();
          break;
        }
      }

      claims.push({
        text: line.replace(/^[-*]\s*/, '').trim(),
        date: dateContext,
        source,
        line: i + 1
      });
    }
  }

  return claims;
}

function extractFromPage(type, slug) {
  const content = readWikiPage(type, slug);
  if (!content) return [];
  return extractClaims(content, `${type}/${slug}`);
}

function extractAll() {
  const allClaims = {};
  const types = ['companies', 'concepts', 'people', 'coffee', 'investing'];

  for (const type of types) {
    const pages = listWikiPages(type);
    for (const page of pages) {
      const claims = extractFromPage(type, page.slug);
      if (claims.length > 0) {
        allClaims[`${type}/${page.slug}`] = claims;
      }
    }
  }

  return allClaims;
}

function logContradiction(entry) {
  const line = `### ${today()}\n\n- **${entry.page}** (line ${entry.line}): ${entry.oldClaim}\n- **Contradicted by**: ${entry.newData}\n- **Resolution**: ${entry.resolution || 'pending'}\n`;

  if (fs.existsSync(CONTRADICTIONS_FILE)) {
    const existing = fs.readFileSync(CONTRADICTIONS_FILE, 'utf-8');
    atomicWrite(CONTRADICTIONS_FILE, existing + '\n' + line);
  } else {
    const header = `# Contradictions Log

> Factual conflicts detected between existing wiki claims and new data.
> Review and resolve: update the wiki page, or note why both claims are valid.

`;
    atomicWrite(CONTRADICTIONS_FILE, header + line);
  }

  appendToLog('contradiction', `${entry.page}: "${entry.oldClaim.slice(0, 60)}..." vs new data`);
  return CONTRADICTIONS_FILE;
}

// CLI
if (require.main === module) {
  const action = process.argv[2];

  if (action === 'extract') {
    const target = process.argv[3];
    if (target) {
      const [type, slug] = target.split('/');
      const claims = extractFromPage(type, slug);
      console.log(JSON.stringify({ page: target, claims }, null, 2));
    } else {
      console.error('Usage: check-contradictions.js extract <type/slug>');
      process.exit(1);
    }

  } else if (action === 'all') {
    const allClaims = extractAll();
    const totalClaims = Object.values(allClaims).reduce((s, c) => s + c.length, 0);
    console.log(JSON.stringify({ totalClaims, pages: Object.keys(allClaims).length, claims: allClaims }, null, 2));

  } else if (action === 'log') {
    const page = process.argv[3];
    const oldClaim = process.argv[4];
    const newData = process.argv[5];
    const resolution = process.argv[6] || 'pending';
    if (!page || !oldClaim || !newData) {
      console.error('Usage: check-contradictions.js log <page> <old_claim> <new_data> [resolution]');
      process.exit(1);
    }
    logContradiction({ page, line: '?', oldClaim, newData, resolution });
    console.log(JSON.stringify({ status: 'ok', action: 'contradiction logged' }));

  } else {
    console.log(`Usage: check-contradictions.js <action>

Actions:
  extract <type/slug>  Extract factual claims from a wiki page
  all                  Extract all claims across wiki
  log <page> <old> <new> [resolution]  Log a detected contradiction`);
  }
}

module.exports = { extractClaims, extractFromPage, extractAll, logContradiction };
