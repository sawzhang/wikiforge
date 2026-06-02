#!/usr/bin/env node

// Bilingual wiki: translate English wiki pages → Simplified Chinese, stored
// alongside as `{slug}.zh.md`. The web server switches between them.
//
//   node scripts/translate.js <type/slug>   # one page
//   node scripts/translate.js stale          # pages whose .zh.md is missing/older than the source
//   node scripts/translate.js all            # force re-translate everything

const fs = require('fs');
const path = require('path');
const core = require('./core.js');

const WIKI = core.WIKI_DIR;
const DIRS = ['companies', 'concepts', 'people', 'coffee', 'investing', 'reflection', 'timeline', '_daily'];
const SKIP = /^(_index|_journal|_learnings|log)\.md$/;

const SYSTEM = `你是专业的技术翻译。把给定的 Markdown 翻译成**简体中文**。严格规则：
- 完整保留所有 Markdown 结构：标题层级、表格、列表、代码块、引用、分隔线。
- **不要翻译**：\`[[type/slug]]\` 双链里的 slug、\`[text](url)\` 里的 url、代码、行内代码、专有名词缩写（GPT-4o、MCP、RAG、arXiv ID 等）、品牌英文名可保留。
- \`[label](path)\` 的 label 和 \`[[type/slug]]\` 紧邻的可见文字可译，但**链接目标本身保持不变**。
- 译文要自然、专业、简洁，符合中文技术写作习惯。
- 只输出翻译后的 Markdown，不要任何解释或代码围栏包裹。`;

function isZh(f) { return /\.zh\.md$/.test(f); }

async function translateFile(absPath) {
  const en = fs.readFileSync(absPath, 'utf8');
  if (!en.trim()) return { skipped: 'empty' };
  const zh = await core.complete(en, { system: SYSTEM, maxTokens: 8000 });
  const out = absPath.replace(/\.md$/, '.zh.md');
  const tmp = out + '.tmp';
  fs.writeFileSync(tmp, zh.trim() + '\n');
  fs.renameSync(tmp, out);
  return { out: path.relative(WIKI, out) };
}

function listTargets(mode) {
  const targets = [];
  for (const dir of DIRS) {
    const dp = path.join(WIKI, dir);
    if (!fs.existsSync(dp)) continue;
    for (const f of fs.readdirSync(dp)) {
      if (!f.endsWith('.md') || isZh(f) || SKIP.test(f)) continue;
      const en = path.join(dp, f);
      const zh = en.replace(/\.md$/, '.zh.md');
      if (mode === 'all') { targets.push(en); continue; }
      // stale: zh missing OR older than en
      if (!fs.existsSync(zh) || fs.statSync(en).mtimeMs > fs.statSync(zh).mtimeMs) targets.push(en);
    }
  }
  return targets;
}

async function main() {
  const arg = process.argv[2];
  if (!arg) { console.log('Usage: translate.js <type/slug> | stale | all'); return; }

  let targets;
  if (arg === 'stale' || arg === 'all') {
    targets = listTargets(arg);
  } else {
    const en = path.join(WIKI, arg.replace(/\.md$/, '') + '.md');
    if (!fs.existsSync(en)) { console.error(`Not found: ${arg}`); process.exit(1); }
    targets = [en];
  }

  console.error(`translating ${targets.length} page(s)…`);
  let ok = 0, fail = 0;
  for (const en of targets) {
    try {
      const r = await translateFile(en);
      ok++;
      console.error(`  ✓ ${path.relative(WIKI, en)} → ${r.out || r.skipped}`);
    } catch (e) {
      fail++;
      console.error(`  ✗ ${path.relative(WIKI, en)}: ${e.message}`);
    }
  }
  console.log(JSON.stringify({ status: 'ok', translated: ok, failed: fail }));
}

module.exports = { translateFile };
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
