#!/usr/bin/env node

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const ROOT = path.resolve(__dirname, '..');
const WIKI_DIR = path.join(ROOT, 'wiki');
const SEARCH_INDEX = path.join(WIKI_DIR, '_search.json');
const PORT = parseInt(process.argv[2]) || 3000;

const STOPWORDS = new Set(['the','a','an','is','are','was','were','be','been','have','has','had','do','does','did','will','would','could','should','this','that','in','on','at','to','for','of','with','by','from','as','or','and','but','not','it','its','的','是','了','在','和','与','对','从','中','为','被','有','也','等','及']);

function tokenize(text) {
  // must match scripts/search-index.js: latin words + CJK bigrams, so Chinese
  // queries hit the bigram-indexed pages (\u6d77\u76d0\u7126\u7cd6 \u2192 \u6d77\u76d0/\u76d0\u7126/\u7126\u7cd6).
  const latin = text.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2);
  const cjk = [];
  for (const run of (text.match(/[\u4e00-\u9fff]+/g) || [])) {
    for (let i = 0; i < run.length - 1; i++) cjk.push(run.slice(i, i + 2));
  }
  return [...latin, ...cjk].filter(w => !STOPWORDS.has(w));
}

function searchWiki(query, topN = 10) {
  if (!fs.existsSync(SEARCH_INDEX)) return [];
  const index = JSON.parse(fs.readFileSync(SEARCH_INDEX, 'utf8'));
  const terms = tokenize(query);
  if (!terms.length) return [];
  const scores = {};
  for (const [slug, { words, terms: pageTerms, title }] of Object.entries(index.pages)) {
    let score = 0;
    for (const t of terms) {
      if (pageTerms[t]) score += (pageTerms[t] / words) * (index.idf[t] || 0);
    }
    if (score > 0) scores[slug] = { score, title };
  }
  return Object.entries(scores).sort((a, b) => b[1].score - a[1].score).slice(0, topN)
    .map(([slug, { title }]) => ({ slug, title }));
}

function mdToHtml(md) {
  const lines = md.split('\n');
  const out = [];
  let inUl = false;
  let inTable = false;
  for (let line of lines) {
    let m;
    if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
      if (!inTable) {
        if (inUl) { out.push('</ul>'); inUl = false; }
        out.push('<table>');
        inTable = true;
      }
      if (line.match(/^\|[\s-:|]+\|$/)) continue;
      const cells = line.split('|').slice(1, -1).map(c => `<td>${inline(c.trim())}</td>`).join('');
      out.push(`<tr>${cells}</tr>`);
    } else {
      if (inTable) { out.push('</table>'); inTable = false; }
      if ((m = line.match(/^(#{1,6})\s+(.*)/))) {
        if (inUl) { out.push('</ul>'); inUl = false; }
        const n = m[1].length;
        out.push(`<h${n}>${inline(m[2])}</h${n}>`);
      } else if ((m = line.match(/^[-*]\s+(.*)/))) {
        if (!inUl) { out.push('<ul>'); inUl = true; }
        out.push(`<li>${inline(m[1])}</li>`);
      } else if (line.match(/^---+$/)) {
        if (inUl) { out.push('</ul>'); inUl = false; }
        out.push('<hr>');
      } else if (line.match(/^>\s*(.*)/)) {
        if (inUl) { out.push('</ul>'); inUl = false; }
        out.push(`<blockquote>${inline(line.replace(/^>\s*/, ''))}</blockquote>`);
      } else {
        if (inUl) { out.push('</ul>'); inUl = false; }
        if (line.trim() === '') out.push('<br>');
        else out.push(`<p>${inline(line)}</p>`);
      }
    }
  }
  if (inUl) out.push('</ul>');
  if (inTable) out.push('</table>');
  return out.join('\n');
}

function inline(text) {
  return text
    .replace(/\[\[([^\]]+)\]\]/g, (_, ref) => {
      const parts = ref.split('/');
      const label = parts[parts.length - 1].replace(/-/g, ' ');
      return `<a href="/${ref}" class="backlink">${label}</a>`;
    })
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

const SIDEBAR_SECTIONS = [
  { dir: 'companies', label: '🏢 Companies' },
  { dir: 'concepts', label: '💡 Concepts' },
  { dir: 'people', label: '👤 People' },
  { dir: 'coffee', label: '☕ Coffee' },
  { dir: 'investing', label: '📈 Investing' },
  { dir: 'reflection', label: '🪞 Reflection' },
  { dir: 'content-log', label: '📝 Content' },
  { dir: 'timeline', label: '🗓 Timeline' },
];

function sidebar(activePath = '') {
  let html = '';
  for (const { dir, label } of SIDEBAR_SECTIONS) {
    const dirPath = path.join(WIKI_DIR, dir);
    if (!fs.existsSync(dirPath)) continue;
    const files = fs.readdirSync(dirPath).filter(f => f.endsWith('.md')).sort();
    if (!files.length) continue;
    const open = activePath.startsWith(dir + '/') ? ' open' : '';
    let items = '';
    for (const f of files) {
      const slug = `${dir}/${f.replace(/\.md$/, '')}`;
      let title = slug;
      try { const m = fs.readFileSync(path.join(dirPath, f), 'utf8').match(/^#\s+(.+)/m); if (m) title = m[1].trim(); } catch {}
      const cls = slug === activePath ? ' class="active"' : '';
      items += `<a href="/${slug}"${cls}>${esc(title)}</a>`;
    }
    html += `<details${open}><summary>${label}<span class="cnt">${files.length}</span></summary><div class="items">${items}</div></details>`;
  }
  const dailyDir = path.join(WIKI_DIR, '_daily');
  if (fs.existsSync(dailyDir)) {
    const dailies = fs.readdirSync(dailyDir).filter(f => f.endsWith('.md')).sort().reverse().slice(0, 10);
    if (dailies.length) {
      const open = activePath.startsWith('_daily/') ? ' open' : '';
      const items = dailies.map(f => { const slug = `_daily/${f.replace(/\.md$/, '')}`; const cls = slug === activePath ? ' class="active"' : ''; return `<a href="/${slug}"${cls}>${f.replace(/\.md$/, '')}</a>`; }).join('');
      html += `<details${open}><summary>🗓 Daily<span class="cnt">${dailies.length}</span></summary><div class="items">${items}</div></details>`;
    }
  }
  return html;
}

function template(title, body, query = '', activePath = '') {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — 知识库</title>
<style>
:root{--bg:#1e1e1e;--bg2:#181818;--accent:#a882ff;--accent2:#7c6ff0;--text:#dcddde;--muted:#8a8a8a;--border:#2b2b2b;--hover:#2a2a2a}
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{background:var(--bg);color:var(--text);font-family:-apple-system,system-ui,"Segoe UI",Roboto,sans-serif;line-height:1.7}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
a.backlink{color:var(--accent);background:#a882ff14;padding:1px 5px;border-radius:4px}
.topbar{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:14px;height:52px;padding:0 16px;background:var(--bg2);border-bottom:1px solid var(--border)}
.topbar .brand{font-weight:700;color:var(--text);font-size:15px}
.topbar .menu{display:none;cursor:pointer;font-size:20px;color:var(--muted)}
.topbar form{flex:1;max-width:520px;margin:0}
.topbar input{width:100%;background:#0f0f0f;border:1px solid var(--border);color:var(--text);padding:8px 12px;border-radius:8px;font-size:14px}
.topbar input:focus{outline:none;border-color:var(--accent)}
.topbar .dash{color:var(--muted);font-size:18px;margin-left:auto}
.layout{display:flex;min-height:calc(100vh - 52px)}
.sidebar{width:264px;flex-shrink:0;background:var(--bg2);border-right:1px solid var(--border);overflow-y:auto;max-height:calc(100vh - 52px);position:sticky;top:52px;padding:10px 8px}
.sidebar details{margin:1px 0}
.sidebar summary{cursor:pointer;padding:6px 10px;border-radius:6px;font-size:13px;font-weight:600;color:#c2c2c2;list-style:none;display:flex;justify-content:space-between;align-items:center}
.sidebar summary::-webkit-details-marker{display:none}
.sidebar summary:hover{background:var(--hover)}
.sidebar .cnt{color:var(--muted);font-weight:400;font-size:11px}
.sidebar .items{padding:2px 0 6px 6px;display:flex;flex-direction:column;border-left:1px solid var(--border);margin-left:12px}
.sidebar .items a{color:#a6a6a6;font-size:13px;padding:5px 10px;border-radius:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sidebar .items a:hover{background:var(--hover);color:var(--text);text-decoration:none}
.sidebar .items a.active{background:#7c6ff033;color:#fff}
.content{flex:1;min-width:0;max-width:880px;margin:0 auto;padding:32px 44px}
h1{font-size:1.9em;color:#fff;margin-top:0;padding-bottom:.3em;border-bottom:1px solid var(--border)}
h2{font-size:1.35em;color:#ededed;margin-top:1.6em;border-bottom:1px solid var(--border);padding-bottom:.2em}
h3{font-size:1.12em;color:#cfc6ff}
code{background:#2a2a2a;padding:2px 6px;border-radius:4px;font-family:"SF Mono",Menlo,monospace;font-size:.88em;color:#e6b8ff}
pre{background:#141414;padding:14px;border-radius:8px;overflow-x:auto;border:1px solid var(--border)}
pre code{background:none;color:var(--text);padding:0}
ul{padding-left:22px}li{margin:4px 0}
table{width:100%;border-collapse:collapse;margin:14px 0;font-size:.95em}
th,td{padding:7px 11px;border:1px solid var(--border);text-align:left}
thead th{background:#242424}tbody tr:nth-child(even){background:#202020}
blockquote{border-left:3px solid var(--accent);padding:2px 14px;color:var(--muted);background:#a882ff0a;margin:12px 0;border-radius:0 6px 6px 0}
hr{border:none;border-top:1px solid var(--border);margin:24px 0}
.results{list-style:none;padding:0}.results li{margin:10px 0;padding:14px 16px;background:var(--bg2);border:1px solid var(--border);border-radius:8px}
.results li a{font-weight:600;font-size:1.05em}
.stats{color:var(--muted);font-size:12px;margin-top:16px}
.tag{display:inline-block;background:#a882ff1f;color:var(--accent);padding:2px 9px;border-radius:10px;font-size:12px;margin:2px}
@media(max-width:800px){
  .topbar .menu{display:block}
  .sidebar{position:fixed;left:0;top:52px;bottom:0;transform:translateX(-100%);transition:transform .2s;z-index:30;box-shadow:2px 0 18px #0009}
  #nt:checked~.layout .sidebar{transform:translateX(0)}
  .content{padding:20px 16px}
}
</style></head><body>
<input type="checkbox" id="nt" hidden>
<header class="topbar">
  <label for="nt" class="menu">☰</label>
  <a class="brand" href="/">🧠 知识库</a>
  <form action="/search"><input name="q" value="${esc(query)}" placeholder="搜索 / Search…" autocomplete="off"></form>
  <a class="dash" href="/dashboard" title="Dashboard">📊</a>
</header>
<div class="layout">
  <aside class="sidebar">${sidebar(activePath)}</aside>
  <main class="content">${body}</main>
</div>
</body></html>`;
}

function readWikiFile(wikiPath) {
  const filePath = path.join(WIKI_DIR, wikiPath + '.md');
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, 'utf8');
}

// --- Dashboard Data ---

function loadJsonFile(filepath) {
  if (!fs.existsSync(filepath)) return null;
  try { return JSON.parse(fs.readFileSync(filepath, 'utf-8')); } catch { return null; }
}

function getDashboardData() {
  const state = loadJsonFile(path.join(ROOT, 'state.json')) || {};
  const products = loadJsonFile(path.join(ROOT, 'state-products.json')) || { products: {} };
  const rssState = loadJsonFile(path.join(ROOT, 'state-rss.json')) || { urls: {} };
  const ytState = loadJsonFile(path.join(ROOT, 'state-youtube.json')) || { ids: {} };
  const xhsState = loadJsonFile(path.join(ROOT, 'state-xiaohongshu.json')) || { ids: {} };

  const scored = Object.values(products.products).filter(p => p.score).sort((a, b) => b.score.overall - a.score.overall);
  const unscored = Object.values(products.products).filter(p => !p.score);

  // Brand distribution
  const brandCounts = {};
  for (const p of Object.values(products.products)) {
    brandCounts[p.brand] = (brandCounts[p.brand] || 0) + 1;
  }

  // Score distribution
  const scoreDistribution = { excellent: 0, good: 0, average: 0, poor: 0 };
  for (const p of scored) {
    if (p.score.overall >= 8) scoreDistribution.excellent++;
    else if (p.score.overall >= 6) scoreDistribution.good++;
    else if (p.score.overall >= 4) scoreDistribution.average++;
    else scoreDistribution.poor++;
  }

  return {
    wiki: state.wikiStats || {},
    scrapeCount: state.scrapeCount || 0,
    lastScrape: state.lastScrape,
    sources: {
      tweets: Object.keys(state.seenTweets || {}).length,
      papers: Object.keys(state.seenPapers || {}).length,
      rss: Object.keys(rssState.urls).length,
      youtube: Object.keys(ytState.ids).length,
      xiaohongshu: Object.keys(xhsState.ids).length
    },
    products: {
      total: Object.keys(products.products).length,
      scored: scored.length,
      unscored: unscored.length,
      rankings: scored.slice(0, 20).map(p => ({
        brand: p.brand, name: p.name, score: p.score.overall,
        positiveRate: p.score.sentiment.positiveRate,
        avgLikes: p.score.engagement.avgLikes,
        avgComments: p.score.engagement.avgComments,
        reviews: p.score.reviewCount,
        commentSentiment: p.score.comments.positiveRate
      })),
      brandCounts,
      scoreDistribution
    }
  };
}

function dashboardHtml() {
  const dashPath = path.join(__dirname, 'dashboard.html');
  if (fs.existsSync(dashPath)) return fs.readFileSync(dashPath, 'utf-8');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dashboard — Knowledge Base</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js"></script>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{background:#0a0a14;color:#d4d4d8;font-family:-apple-system,system-ui,"Segoe UI",sans-serif}
.header{padding:20px 32px;display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #1a1a2e}
.header h1{font-size:20px;color:#e2e8f0}.header a{color:#60a5fa;font-size:13px;text-decoration:none}
.grid{display:grid;gap:16px;padding:24px 32px}
.row-4{grid-template-columns:repeat(4,1fr)}
.row-3{grid-template-columns:repeat(3,1fr)}
.row-2{grid-template-columns:1fr 1fr}
.card{background:#12121e;border:1px solid #1e1e30;border-radius:12px;padding:20px}
.card h3{color:#71717a;font-size:12px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px}
.card .value{font-size:28px;font-weight:700;color:#e2e8f0}
.card .sub{font-size:12px;color:#4ade80;margin-top:4px}
.card .sub.warn{color:#f59e0b}
.card canvas{margin-top:12px}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;color:#71717a;font-size:11px;text-transform:uppercase;padding:8px 12px;border-bottom:1px solid #1e1e30}
td{padding:8px 12px;border-bottom:1px solid #1e1e3060}
tr:hover{background:#1a1a2e}
.score{display:inline-block;padding:2px 8px;border-radius:10px;font-weight:600;font-size:12px}
.score.high{background:#4ade8022;color:#4ade80}
.score.mid{background:#60a5fa22;color:#60a5fa}
.score.low{background:#f59e0b22;color:#f59e0b}
.score.bad{background:#ef444422;color:#ef4444}
.bar{height:6px;border-radius:3px;background:#1e1e30;position:relative;margin-top:4px}
.bar-fill{height:100%;border-radius:3px;position:absolute;top:0;left:0}
@media(max-width:768px){.row-4,.row-3{grid-template-columns:1fr 1fr}.row-2{grid-template-columns:1fr}}
</style></head><body>
<div class="header">
  <h1>📊 Knowledge Base Dashboard</h1>
  <span><a href="/">← Wiki</a> &nbsp; <a href="/api/dashboard">API</a></span>
</div>
<div id="app">Loading...</div>
<script>
async function load() {
  const res = await fetch('/api/dashboard');
  const d = await res.json();
  const app = document.getElementById('app');

  const scoreClass = s => s >= 8 ? 'high' : s >= 6 ? 'mid' : s >= 4 ? 'low' : 'bad';

  app.innerHTML = \`
  <div class="grid row-4">
    <div class="card"><h3>Wiki Pages</h3><div class="value">\${d.wiki.companies+d.wiki.concepts+d.wiki.people+d.wiki.coffee+d.wiki.investing+d.wiki.reflection}</div><div class="sub">\${d.wiki.totalWords?.toLocaleString()} words</div></div>
    <div class="card"><h3>Products Tracked</h3><div class="value">\${d.products.total}</div><div class="sub">\${d.products.scored} scored, \${d.products.unscored} pending</div></div>
    <div class="card"><h3>Data Sources</h3><div class="value">\${d.sources.tweets+d.sources.papers+d.sources.rss+d.sources.youtube+d.sources.xiaohongshu}</div><div class="sub">tweets:\${d.sources.tweets} rss:\${d.sources.rss} xhs:\${d.sources.xiaohongshu}</div></div>
    <div class="card"><h3>Scrape Cycles</h3><div class="value">\${d.scrapeCount}</div><div class="sub \${d.lastScrape?'':'warn'}">Last: \${d.lastScrape ? new Date(d.lastScrape).toLocaleDateString() : 'never'}</div></div>
  </div>

  <div class="grid row-2">
    <div class="card"><h3>Wiki Composition</h3><canvas id="wikiChart" height="200"></canvas></div>
    <div class="card"><h3>Product Score Distribution</h3><canvas id="scoreChart" height="200"></canvas></div>
  </div>

  <div class="grid row-2">
    <div class="card"><h3>Data Collection</h3><canvas id="sourceChart" height="200"></canvas></div>
    <div class="card"><h3>Brand Coverage</h3><canvas id="brandChart" height="200"></canvas></div>
  </div>

  <div class="grid" style="grid-template-columns:1fr">
    <div class="card">
      <h3>Product Rankings</h3>
      <table>
        <tr><th>Rank</th><th>Brand</th><th>Product</th><th>Score</th><th>Positive%</th><th>Avg Likes</th><th>Comments</th><th>Reviews</th></tr>
        \${d.products.rankings.map((p,i) => \`<tr>
          <td>\${i+1}</td><td>\${p.brand}</td><td>\${p.name}</td>
          <td><span class="score \${scoreClass(p.score)}">\${p.score}/10</span></td>
          <td><div class="bar"><div class="bar-fill" style="width:\${p.positiveRate}%;background:\${p.positiveRate>50?'#4ade80':p.positiveRate>25?'#60a5fa':'#f59e0b'}"></div></div>\${p.positiveRate}%</td>
          <td>\${p.avgLikes?.toLocaleString()}</td>
          <td>\${p.avgComments?.toLocaleString()}</td>
          <td>\${p.reviews}</td>
        </tr>\`).join('')}
      </table>
    </div>
  </div>\`;

  // Wiki Composition Donut
  new Chart(document.getElementById('wikiChart'), {
    type:'doughnut', data:{
      labels:['Companies','Concepts','People','Coffee','Investing','Reflection'],
      datasets:[{data:[d.wiki.companies,d.wiki.concepts,d.wiki.people,d.wiki.coffee,d.wiki.investing,d.wiki.reflection],
        backgroundColor:['#60a5fa','#a78bfa','#f472b6','#4ade80','#fbbf24','#67e8f9'],borderWidth:0}]
    },options:{plugins:{legend:{position:'bottom',labels:{color:'#888',font:{size:11}}}},cutout:'60%'}
  });

  // Score Distribution
  const sd = d.products.scoreDistribution;
  new Chart(document.getElementById('scoreChart'), {
    type:'bar', data:{
      labels:['8-10 Excellent','6-8 Good','4-6 Average','0-4 Poor'],
      datasets:[{data:[sd.excellent,sd.good,sd.average,sd.poor],
        backgroundColor:['#4ade80','#60a5fa','#fbbf24','#ef4444'],borderRadius:6}]
    },options:{plugins:{legend:{display:false}},scales:{y:{ticks:{color:'#666'},grid:{color:'#1e1e30'}},x:{ticks:{color:'#888'},grid:{display:false}}}}
  });

  // Source Collection
  new Chart(document.getElementById('sourceChart'), {
    type:'bar', data:{
      labels:['Tweets','Papers','RSS','YouTube','XHS'],
      datasets:[{label:'Items Collected',data:[d.sources.tweets,d.sources.papers,d.sources.rss,d.sources.youtube,d.sources.xiaohongshu],
        backgroundColor:['#60a5fa','#a78bfa','#4ade80','#ef4444','#fbbf24'],borderRadius:6}]
    },options:{indexAxis:'y',plugins:{legend:{display:false}},scales:{x:{ticks:{color:'#666'},grid:{color:'#1e1e30'}},y:{ticks:{color:'#888'},grid:{display:false}}}}
  });

  // Brand Coverage
  const brands = Object.entries(d.products.brandCounts);
  new Chart(document.getElementById('brandChart'), {
    type:'doughnut', data:{
      labels:brands.map(b=>b[0]),
      datasets:[{data:brands.map(b=>b[1]),
        backgroundColor:['#4ade80','#60a5fa','#f472b6','#fbbf24','#a78bfa','#67e8f9','#ef4444'],borderWidth:0}]
    },options:{plugins:{legend:{position:'bottom',labels:{color:'#888',font:{size:11}}}},cutout:'60%'}
  });
}
load();
</script></body></html>`;
}

const server = http.createServer((req, res) => {
  const parsed = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = decodeURIComponent(parsed.pathname);
  const q = (parsed.searchParams.get('q') || '').trim();

  res.setHeader('Content-Type', 'text/html; charset=utf-8');

  if (pathname === '/dashboard') {
    res.end(dashboardHtml());
    return;
  }

  if (pathname === '/api/dashboard') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(getDashboardData()));
    return;
  }

  if (pathname === '/api/search') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(searchWiki(q)));
    return;
  }

  if (pathname === '/search') {
    const results = searchWiki(q);
    const items = results.length
      ? results.map(r => `<li><a href="/${r.slug}">${r.title || r.slug}</a> <small style="color:#666">${r.slug}</small></li>`).join('')
      : '<li>未找到结果 / No results found.</li>';
    const count = results.length ? `<p class="stats">找到 ${results.length} 个结果 / ${results.length} results</p>` : '';
    res.end(template(`搜索: ${q}`, `<h1>搜索 / Search: ${q}</h1><ul class="results">${items}</ul>${count}`, q));
    return;
  }

  if (pathname === '/') {
    const content = readWikiFile('_index');
    if (!content) { res.statusCode = 404; res.end(template('未找到', '<h1>_index.md 不存在</h1>')); return; }
    res.end(template('知识库首页', mdToHtml(content), '', '/'));
    return;
  }

  const wikiPath = pathname.replace(/^\//, '').replace(/\.md$/, '');
  const content = readWikiFile(wikiPath);
  if (!content) {
    res.statusCode = 404;
    res.end(template('未找到 / Not Found', `<h1>页面未找到 / Not Found</h1><p>路径 <code>${wikiPath}</code> 不存在</p><p><a href="/">← 返回首页</a></p>`));
    return;
  }
  const title = (content.match(/^#\s+(.+)/m) || [])[1] || wikiPath;
  res.end(template(title, mdToHtml(content), '', wikiPath));
});

server.listen(PORT, () => console.log(`Wiki 知识库运行中 / Wiki server running at http://localhost:${PORT}`));
