#!/usr/bin/env node

// Unified knowledge platform server (P1 + P2).
// - Claude warm-editorial web UI (cream / clay / serif) with a 3-pane layout:
//   sidebar file-tree · reader · Ask chat panel
// - /api/chat   SSE streaming chatbot (LLM + wiki via KnowledgeCore)
// - /api/search JSON search
// - /:wikipath  rendered wiki page
// Supersedes serve.js. Reuses scripts/core.js as the single service layer.

const http = require('http');
const fs = require('fs');
const path = require('path');
const core = require('./core.js');

const ROOT = path.resolve(__dirname, '..');
const WIKI_DIR = path.join(ROOT, 'wiki');
const PORT = parseInt(process.argv[2]) || 3000;

// ---------- markdown ----------
function inline(text) {
  return esc(text)
    .replace(/\[\[([^\]]+)\]\]/g, (_, ref) => {
      const label = ref.split('/').pop().replace(/-/g, ' ');
      return `<a href="/${ref}" class="backlink">${label}</a>`;
    })
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function mdToHtml(md) {
  const lines = md.split('\n'); const out = []; let inUl = false, inTable = false, tHead = false;
  for (const line of lines) {
    let m;
    if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
      if (!inTable) { if (inUl) { out.push('</ul>'); inUl = false; } out.push('<table>'); inTable = true; tHead = true; }
      if (line.match(/^\s*\|[\s\-:|]+\|\s*$/)) { tHead = false; continue; }
      const tag = tHead ? 'th' : 'td';
      const cells = line.split('|').slice(1, -1).map(c => `<${tag}>${inline(c.trim())}</${tag}>`).join('');
      out.push(`<tr>${cells}</tr>`); tHead = false;
    } else {
      if (inTable) { out.push('</table>'); inTable = false; }
      if ((m = line.match(/^(#{1,6})\s+(.*)/))) { if (inUl) { out.push('</ul>'); inUl = false; } out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); }
      else if ((m = line.match(/^[-*]\s+(.*)/))) { if (!inUl) { out.push('<ul>'); inUl = true; } out.push(`<li>${inline(m[1])}</li>`); }
      else if (line.match(/^---+$/)) { if (inUl) { out.push('</ul>'); inUl = false; } out.push('<hr>'); }
      else if (line.match(/^>\s*(.*)/)) { if (inUl) { out.push('</ul>'); inUl = false; } out.push(`<blockquote>${inline(line.replace(/^>\s*/, ''))}</blockquote>`); }
      else { if (inUl) { out.push('</ul>'); inUl = false; } if (line.trim() === '') out.push(''); else out.push(`<p>${inline(line)}</p>`); }
    }
  }
  if (inUl) out.push('</ul>'); if (inTable) out.push('</table>');
  return out.join('\n');
}

// ---------- sidebar ----------
const SECTIONS = [
  { dir: 'companies', label: 'Companies' }, { dir: 'concepts', label: 'Concepts' },
  { dir: 'people', label: 'People' }, { dir: 'coffee', label: 'Coffee' },
  { dir: 'investing', label: 'Investing' }, { dir: 'reflection', label: 'Reflection' },
  { dir: 'content-log', label: 'Content' }, { dir: 'timeline', label: 'Timeline' },
];
function sidebar(active = '') {
  let html = '';
  for (const { dir, label } of SECTIONS) {
    const dp = path.join(WIKI_DIR, dir);
    if (!fs.existsSync(dp)) continue;
    const files = fs.readdirSync(dp).filter(f => f.endsWith('.md')).sort();
    if (!files.length) continue;
    const open = active.startsWith(dir + '/') ? ' open' : '';
    const items = files.map(f => {
      const slug = `${dir}/${f.replace(/\.md$/, '')}`;
      let title = slug;
      try { const mm = fs.readFileSync(path.join(dp, f), 'utf8').match(/^#\s+(.+)/m); if (mm) title = mm[1].trim(); } catch {}
      return `<a href="/${slug}"${slug === active ? ' class="on"' : ''}>${esc(title)}</a>`;
    }).join('');
    html += `<details${open}><summary>${label}<i>${files.length}</i></summary><div class="grp">${items}</div></details>`;
  }
  const dd = path.join(WIKI_DIR, '_daily');
  if (fs.existsSync(dd)) {
    const ds = fs.readdirSync(dd).filter(f => f.endsWith('.md')).sort().reverse().slice(0, 10);
    if (ds.length) html += `<details${active.startsWith('_daily/') ? ' open' : ''}><summary>Daily<i>${ds.length}</i></summary><div class="grp">${ds.map(f => { const s = `_daily/${f.replace(/\.md$/, '')}`; return `<a href="/${s}"${s === active ? ' class="on"' : ''}>${f.replace(/\.md$/, '')}</a>`; }).join('')}</div></details>`;
  }
  return html;
}

// ---------- page shell ----------
function shell(title, bodyHtml, active = '', lang = 'en') {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · 知识库</title>${STYLE}</head><body>
<input type="checkbox" id="navT" hidden><input type="checkbox" id="askT" hidden>
<header class="top">
  <label for="navT" class="icon nav-ic">☰</label>
  <a class="brand" href="/">✦ 知识库</a>
  <form class="find" action="/search"><input name="q" placeholder="搜索知识库…" autocomplete="off"></form>
  <button class="lang" onclick="toggleLang()" title="切换中英文">${lang === 'zh' ? 'EN' : '中'}</button>
  <label for="askT" class="icon ask-ic" title="Ask">✦ Ask</label>
</header>
<div class="wrap">
  <aside class="side">${sidebar(active)}</aside>
  <main class="read">${bodyHtml}</main>
  <aside class="ask">
    <div class="ask-h">✦ 问知识库 <label for="askT" class="ask-x">×</label></div>
    <div class="ask-log" id="log"><div class="msg bot"><div class="bub">嗨，我是基于你知识库的助手。问我任何关于 AI、咖啡茶饮、投资的问题——我只依据 wiki 内容回答并标注来源。</div></div></div>
    <form class="ask-in" id="askForm"><textarea id="q" rows="1" placeholder="问点什么…（Enter 发送）"></textarea><button type="submit" id="send">→</button></form>
  </aside>
</div>${CHAT_JS}</body></html>`;
}

const STYLE = `<style>
:root{--bg:#faf9f5;--panel:#f3f1e9;--panel2:#eeebe0;--ink:#3d3a35;--ink2:#56524a;--mut:#928c7e;--clay:#d97757;--clay2:#c45d3f;--line:#e6e1d4;--serif:"Iowan Old Style","Palatino Linotype",Palatino,"Songti SC",Georgia,serif}
*{box-sizing:border-box}html,body{margin:0;height:100%}
body{background:var(--bg);color:var(--ink);font-family:-apple-system,system-ui,"PingFang SC","Segoe UI",sans-serif;line-height:1.72;font-size:15.5px}
a{color:var(--clay2);text-decoration:none}a:hover{text-decoration:underline}
.backlink{color:var(--clay2);background:#d977571a;padding:0 4px;border-radius:4px}
.top{position:sticky;top:0;z-index:30;display:flex;align-items:center;gap:14px;height:56px;padding:0 18px;background:#faf9f5e6;backdrop-filter:saturate(1.4) blur(8px);border-bottom:1px solid var(--line)}
.top .brand{font-family:var(--serif);font-size:19px;font-weight:600;color:var(--ink);letter-spacing:.3px}
.top .find{flex:1;max-width:460px;margin:0}
.top .find input{width:100%;background:#fff;border:1px solid var(--line);color:var(--ink);padding:9px 14px;border-radius:10px;font-size:14px}
.top .find input:focus{outline:none;border-color:var(--clay);box-shadow:0 0 0 3px #d9775722}
.icon{cursor:pointer;color:var(--ink2);font-size:14px;user-select:none}
.lang{margin-left:auto;cursor:pointer;border:1px solid var(--line);background:#fff;color:var(--ink2);padding:6px 11px;border-radius:9px;font-size:13px;font-weight:600;font-family:var(--serif)}.lang:hover{border-color:var(--clay);color:var(--clay2)}
.ask-ic{font-family:var(--serif);font-weight:600;border:1px solid var(--line);padding:6px 12px;border-radius:9px;background:#fff}
.ask-ic:hover{border-color:var(--clay);color:var(--clay2)}
.nav-ic{display:none;font-size:20px}
.wrap{display:flex;min-height:calc(100vh - 56px)}
.side{width:256px;flex-shrink:0;background:var(--panel);border-right:1px solid var(--line);overflow-y:auto;max-height:calc(100vh - 56px);position:sticky;top:56px;padding:14px 10px}
.side details{margin:1px 0}
.side summary{cursor:pointer;list-style:none;display:flex;justify-content:space-between;align-items:center;padding:7px 11px;border-radius:8px;font-size:13px;font-weight:600;color:var(--ink2)}
.side summary::-webkit-details-marker{display:none}.side summary:hover{background:#e7e2d4}
.side summary i{color:var(--mut);font-style:normal;font-size:11px;font-weight:500}
.side .grp{display:flex;flex-direction:column;margin:2px 0 8px 11px;border-left:1px solid var(--line);padding-left:7px}
.side .grp a{color:var(--ink2);font-size:13px;padding:5px 10px;border-radius:7px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.side .grp a:hover{background:#e7e2d4;text-decoration:none;color:var(--ink)}
.side .grp a.on{background:#d977571f;color:var(--clay2);font-weight:600}
.read{flex:1;min-width:0;max-width:780px;margin:0 auto;padding:42px 52px 80px}
.read h1{font-family:var(--serif);font-size:2.1em;font-weight:600;color:var(--ink);margin:.2em 0 .6em;line-height:1.25}
.read h2{font-family:var(--serif);font-size:1.5em;font-weight:600;margin:1.7em 0 .5em;padding-bottom:.25em;border-bottom:1px solid var(--line)}
.read h3{font-size:1.18em;font-weight:650;color:var(--ink);margin:1.4em 0 .4em}
.read p{margin:.7em 0}.read ul{padding-left:24px}.read li{margin:5px 0}
.read code{background:var(--panel2);padding:2px 6px;border-radius:5px;font-family:"SF Mono",Menlo,monospace;font-size:.86em;color:var(--clay2)}
.read pre{background:#fff;border:1px solid var(--line);padding:14px;border-radius:10px;overflow-x:auto}
.read table{width:100%;border-collapse:collapse;margin:16px 0;font-size:.93em}
.read th,.read td{padding:8px 12px;border:1px solid var(--line);text-align:left}
.read thead th,.read tr:first-child th{background:var(--panel)}.read tbody tr:nth-child(even){background:#fcfbf7}
.read blockquote{border-left:3px solid var(--clay);background:#d977570d;margin:14px 0;padding:6px 16px;border-radius:0 8px 8px 0;color:var(--ink2)}
.read hr{border:none;border-top:1px solid var(--line);margin:28px 0}
.results{list-style:none;padding:0}.results li{margin:12px 0;padding:16px 18px;background:#fff;border:1px solid var(--line);border-radius:12px}
.results li a{font-weight:600;font-size:1.06em}.results .sc{color:var(--mut);font-size:12px;margin-left:8px}
/* ask panel */
.ask{width:380px;flex-shrink:0;background:var(--panel);border-left:1px solid var(--line);position:sticky;top:56px;height:calc(100vh - 56px);display:flex;flex-direction:column}
.ask-h{font-family:var(--serif);font-weight:600;font-size:16px;padding:16px 18px;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;align-items:center}
.ask-x{display:none;cursor:pointer;color:var(--mut);font-size:22px;line-height:1}
.ask-log{flex:1;overflow-y:auto;padding:18px;display:flex;flex-direction:column;gap:14px}
.msg{display:flex}.msg.me{justify-content:flex-end}
.bub{max-width:90%;padding:11px 14px;border-radius:14px;font-size:14px;line-height:1.6}
.msg.me .bub{background:var(--clay);color:#fff;border-bottom-right-radius:4px}
.msg.bot .bub{background:#fff;border:1px solid var(--line);border-bottom-left-radius:4px}
.bub h1,.bub h2,.bub h3{font-size:1em;margin:.5em 0 .3em}.bub table{font-size:.9em;border-collapse:collapse;margin:6px 0}.bub td,.bub th{border:1px solid var(--line);padding:3px 7px}.bub ul{padding-left:18px;margin:.4em 0}.bub code{background:var(--panel2);padding:1px 4px;border-radius:4px;font-size:.85em}
.cites{margin-top:8px;font-size:11px;color:var(--mut)}.cites a{color:var(--clay2)}
.ask-in{display:flex;gap:8px;padding:14px;border-top:1px solid var(--line)}
.ask-in textarea{flex:1;resize:none;background:#fff;border:1px solid var(--line);border-radius:11px;padding:10px 12px;font:inherit;font-size:14px;max-height:120px}
.ask-in textarea:focus{outline:none;border-color:var(--clay);box-shadow:0 0 0 3px #d9775722}
.ask-in button{width:42px;border:none;border-radius:11px;background:var(--clay);color:#fff;font-size:18px;cursor:pointer}.ask-in button:hover{background:var(--clay2)}.ask-in button:disabled{opacity:.5;cursor:default}
.typing{color:var(--mut);font-size:13px}
@media(max-width:1100px){.ask{position:fixed;right:0;top:56px;transform:translateX(100%);transition:transform .22s;z-index:40;box-shadow:-3px 0 22px #0002}#askT:checked~.wrap .ask{transform:translateX(0)}.ask-x{display:block}}
@media(max-width:820px){.nav-ic{display:block}.side{position:fixed;left:0;top:56px;bottom:0;transform:translateX(-100%);transition:transform .22s;z-index:40;box-shadow:3px 0 22px #0002}#navT:checked~.wrap .side{transform:translateX(0)}.read{padding:26px 20px}}
</style>`;

const CHAT_JS = `<script>
function toggleLang(){var zh=document.cookie.indexOf('lang=zh')>=0;document.cookie='lang='+(zh?'en':'zh')+';path=/;max-age=31536000';location.reload();}
const log=document.getElementById('log'),form=document.getElementById('askForm'),q=document.getElementById('q'),send=document.getElementById('send');
const hist=[];
q.addEventListener('input',()=>{q.style.height='auto';q.style.height=Math.min(q.scrollHeight,120)+'px';});
q.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();form.requestSubmit();}});
function add(cls,html){const m=document.createElement('div');m.className='msg '+cls;m.innerHTML='<div class="bub">'+html+'</div>';log.appendChild(m);log.scrollTop=log.scrollHeight;return m.querySelector('.bub');}
function mdLite(t){return t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/\\[\\[([^\\]]+)\\]\\]/g,(_,r)=>'<a href="/'+r+'" target="_blank">'+r.split('/').pop().replace(/-/g,' ')+'</a>').replace(/\\*\\*([^*]+)\\*\\*/g,'<strong>$1</strong>').replace(/\`([^\`]+)\`/g,'<code>$1</code>').replace(/\\n/g,'<br>');}
form.addEventListener('submit',async e=>{e.preventDefault();const text=q.value.trim();if(!text)return;q.value='';q.style.height='auto';add('me',text.replace(/</g,'&lt;'));send.disabled=true;
  const bub=add('bot','<span class="typing">思考中…</span>');let acc='';
  try{const res=await fetch('/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({question:text,history:hist})});
    const rd=res.body.getReader(),dec=new TextDecoder();let buf='';
    while(true){const{done,value}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});let nl;while((nl=buf.indexOf('\\n'))>=0){const line=buf.slice(0,nl).trim();buf=buf.slice(nl+1);if(!line.startsWith('data:'))continue;const ev=JSON.parse(line.slice(5));if(ev.t==='token'){acc+=ev.v;bub.innerHTML=mdLite(acc);log.scrollTop=log.scrollHeight;}else if(ev.t==='done'){bub.innerHTML=mdLite(acc)+(ev.citations&&ev.citations.length?'<div class="cites">来源: '+ev.citations.map(c=>'<a href="/'+c+'" target="_blank">'+c+'</a>').join(' · ')+'</div>':'');hist.push({role:'user',content:text},{role:'assistant',content:acc});}else if(ev.t==='error'){bub.innerHTML='<span style="color:#c45d3f">出错: '+ev.v+'</span>';}}}
  }catch(err){bub.innerHTML='<span style="color:#c45d3f">连接失败: '+err.message+'</span>';}
  send.disabled=false;q.focus();});
</script>`;

function langOf(req) {
  return /(?:^|;\s*)lang=zh(?:;|$)/.test(req.headers.cookie || '') ? 'zh' : 'en';
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${PORT}`);
  const p = decodeURIComponent(u.pathname);
  const lang = langOf(req);

  if (p === '/api/search') {
    const r = core.search(u.searchParams.get('q') || '', 10);
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(r)); return;
  }

  if (p === '/api/chat' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const sse = o => res.write(`data: ${JSON.stringify(o)}\n\n`);
      try {
        const { question, history } = JSON.parse(body || '{}');
        const r = await core.ask(String(question || ''), { history: (history || []).slice(-8), onToken: t => sse({ t: 'token', v: t }) });
        sse({ t: 'done', citations: r.citations, pages: r.pages });
      } catch (e) { sse({ t: 'error', v: (e.message || 'unknown').slice(0, 200) }); }
      res.end();
    });
    return;
  }

  if (p === '/search') {
    const q = u.searchParams.get('q') || '';
    const hits = q ? core.search(q, 20) : [];
    const items = hits.length ? hits.map(h => `<li><a href="/${h.slug}">${esc(h.title)}</a><span class="sc">${h.score}</span></li>`).join('')
      : (q ? '<li>未找到结果。试试右上角 ✦ Ask 直接提问。</li>' : '');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(shell(`搜索: ${q}`, `<h1>搜索 “${esc(q)}”</h1><ul class="results">${items}</ul>`, '', lang)); return;
  }

  if (p === '/') {
    // homepage: prefer translated index headers if a _index.zh exists, else EN
    const idx = (lang === 'zh' && core.getPage('_index.zh')) || core.readIndex() || '# 知识库\n\n_index.md 不存在';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(shell('首页', mdToHtml(idx), '/', lang)); return;
  }

  const slug = p.replace(/^\//, '').replace(/\.md$/, '');
  // language: when zh, serve {slug}.zh.md if it exists, else fall back to EN.
  const md = (lang === 'zh' && core.getPage(slug + '.zh')) || core.getPage(slug);
  if (md == null) {
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(shell('未找到', `<h1>页面未找到</h1><p><code>${esc(slug)}</code> 不存在。</p><p><a href="/">← 返回首页</a></p>`, '', lang)); return;
  }
  const title = (md.match(/^#\s+(.+)/m) || [])[1] || slug;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(shell(title, mdToHtml(md), slug, lang));
});

server.listen(PORT, () => console.log(`知识平台运行中 / Knowledge platform at http://localhost:${PORT}`));
