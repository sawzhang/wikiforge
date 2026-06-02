#!/usr/bin/env node

// KnowledgeCore — the shared service layer behind every outward surface
// (web chat, MCP, REST/A2A). LLM + wiki pattern (no RAG/embeddings): retrieve
// candidate wiki pages via the existing TF-IDF index, feed their full text to
// MiniMax, stream a cited answer.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WIKI_DIR = path.join(ROOT, 'wiki');
const SEARCH_INDEX = path.join(WIKI_DIR, '_search.json');

function loadEnv() {
  const p = path.join(ROOT, '.env');
  const out = {};
  if (!fs.existsSync(p)) return out;
  for (const line of fs.readFileSync(p, 'utf-8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
const ENV = loadEnv();
const MM_BASE = ENV.MINIMAX_BASE_URL || 'https://api.minimaxi.com/anthropic';
const MM_KEY = ENV.MINIMAX_API_KEY || '';
const MM_MODEL = ENV.MINIMAX_MODEL || 'MiniMax-M3';

// --- retrieval: reuse the bigram TF-IDF index (matches search-index.js) ---
const STOPWORDS = new Set(['the', 'a', 'an', 'is', 'are', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', '的', '是', '了', '在', '和', '与', '对', '从', '中', '为', '有', '也', '等', '及']);
function tokenize(text) {
  const latin = text.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2);
  const cjk = [];
  for (const run of (text.match(/[一-鿿]+/g) || [])) {
    for (let i = 0; i < run.length - 1; i++) cjk.push(run.slice(i, i + 2));
  }
  return [...latin, ...cjk].filter(w => !STOPWORDS.has(w));
}

function search(query, topN = 6) {
  if (!fs.existsSync(SEARCH_INDEX)) return [];
  const index = JSON.parse(fs.readFileSync(SEARCH_INDEX, 'utf8'));
  const terms = tokenize(query);
  if (!terms.length) return [];
  const scores = {};
  for (const [slug, { words, terms: pageTerms, title }] of Object.entries(index.pages)) {
    let score = 0;
    for (const t of terms) if (pageTerms[t]) score += (pageTerms[t] / words) * (index.idf[t] || 0);
    if (score > 0) scores[slug] = { score, title };
  }
  return Object.entries(scores).sort((a, b) => b[1].score - a[1].score).slice(0, topN)
    .map(([slug, { title, score }]) => ({ slug, title, score: +score.toFixed(4) }));
}

function getPage(slug) {
  const fp = path.join(WIKI_DIR, slug.replace(/\.md$/, '') + '.md');
  if (!fp.startsWith(WIKI_DIR) || !fs.existsSync(fp)) return null;
  return fs.readFileSync(fp, 'utf8');
}

function readIndex() {
  const fp = path.join(WIKI_DIR, '_index.md');
  return fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : '';
}

function recent(n = 7) {
  const dir = path.join(WIKI_DIR, '_daily');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort().reverse().slice(0, n)
    .map(f => ({ slug: `_daily/${f.replace(/\.md$/, '')}`, date: f.replace(/\.md$/, '') }));
}

// --- generation: MiniMax streaming (Anthropic-compatible messages API) ---
// MiniMax-M3 is a reasoning model: SSE emits thinking_delta then text_delta —
// only text_delta is the answer. onToken receives answer text chunks.
async function ask(question, { onToken, history = [], k = 6, maxPageChars = 6000 } = {}) {
  const hits = search(question, k);
  const context = hits.map(h => {
    const body = (getPage(h.slug) || '').slice(0, maxPageChars);
    return `### [[${h.slug}]] — ${h.title}\n${body}`;
  }).join('\n\n---\n\n');

  const system = `你是个人知识库的问答助手。**只依据下面提供的 wiki 页内容回答**，不要编造或使用外部知识。
- 回答简洁、直接、用中文（除非用户用英文提问）。
- 在相关句末用 \`[[type/slug]]\` 标注引用来源（例如 [[coffee/product-report]]）。
- 如果提供的资料不足以回答，直说"知识库里暂无相关信息"，不要编。

# 可用 wiki 页（检索自知识库）
${context || '（未检索到相关页）'}`;

  const messages = [...history.filter(m => m.role && m.content), { role: 'user', content: question }];

  const res = await fetch(`${MM_BASE}/v1/messages`, {
    method: 'POST',
    headers: { 'x-api-key': MM_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ model: MM_MODEL, max_tokens: 2000, system, messages, stream: true }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`MiniMax ${res.status}: ${errText.slice(0, 200)}`);
  }

  let answer = '';
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let ev;
      try { ev = JSON.parse(data); } catch { continue; }
      if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
        answer += ev.delta.text;
        if (onToken) onToken(ev.delta.text);
      }
    }
  }
  return { answer, citations: hits.map(h => h.slug), pages: hits };
}

// non-streaming completion (used by translation etc.)
async function complete(prompt, { system, maxTokens = 4000 } = {}) {
  const res = await fetch(`${MM_BASE}/v1/messages`, {
    method: 'POST',
    headers: { 'x-api-key': MM_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ model: MM_MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!res.ok) throw new Error(`MiniMax ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
  const j = await res.json();
  return (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
}

module.exports = { search, getPage, readIndex, recent, ask, complete, tokenize, WIKI_DIR, ROOT };

// --- CLI: node scripts/core.js ask "question" | search "query" ---
if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  const arg = rest.join(' ');
  if (cmd === 'search') {
    console.log(JSON.stringify(search(arg), null, 2));
  } else if (cmd === 'ask') {
    ask(arg, { onToken: t => process.stdout.write(t) })
      .then(r => { console.log(`\n\n— 引用: ${r.citations.join(', ')}`); })
      .catch(e => { console.error('Error:', e.message); process.exit(1); });
  } else {
    console.log('Usage: core.js search "query" | ask "question"');
  }
}
