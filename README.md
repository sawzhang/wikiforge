# wikiforge

A self-hosting **personal knowledge platform**: it scrapes the sources you care about, uses an LLM to **compile** them into an interconnected wiki, and serves that knowledge to **humans (web + chat), agents (MCP), and programs (API)** — all from one self-running daemon.

Inspired by [Karpathy's LLM knowledge-base pattern](https://x.com/karpathy): **compile, don't just retrieve**. Knowledge is distilled into living wiki pages once, then kept updated — instead of re-deriving it from raw sources (or a vector store) on every query.

> ⚠️ This repo is the **framework / code only**. Your scraped data and wiki content stay on your own machine.

## Why

Most "chat with your docs" tools are RAG: chunk everything, embed it, retrieve fragments at query time. This takes the opposite bet — an LLM continuously **compiles** raw sources into a curated, backlinked wiki (`[[type/slug]]`), and answers questions by reading the actual compiled pages. The wiki is the thing that compounds; the scrapers and the LLM just keep it fresh.

```
 sources ──▶ raw/ (immutable)
 (X, arXiv,    │
  RSS, YT,  LLM compile  ◀── the only step that "thinks"
  小红书)       │
            wiki/*.md (living, backlinked knowledge)
                │
   ┌────────────┼────────────────────────┐
   ▼            ▼                         ▼
 Web + Ask    MCP server              REST / SSE
 (chat)       (external agents)        API
```

## Features

- **Self-running daemon** — built-in cron, crash auto-restart, graceful shutdown, health endpoint. No `cron`/launchd/systemd needed; it supervises itself in code (`scripts/daemon.js`).
- **LLM compile** — raw scrapes → interconnected wiki pages, incrementally enriched (never rewritten). Routed through any Anthropic-compatible endpoint (default: MiniMax).
- **Multi-source ingestion** — Twitter/X (via bb-browser), arXiv papers + PDFs, RSS, YouTube transcripts, Xiaohongshu — on a rotation with per-cycle rate limits and rotation to avoid blocks.
- **LLM + wiki chatbot** — ask questions in natural language; it retrieves relevant pages and streams a **cited** answer (`scripts/core.js` → `ask()`). No vector DB.
- **Web UI** — warm editorial design, file-tree sidebar, reader, and a streaming **Ask** chat panel (`scripts/server.js`).
- **Bilingual** — pages auto-translate to Chinese on compile (`{slug}.zh.md`); a 中/EN toggle switches the whole site, with graceful fallback (`scripts/translate.js`).
- **MCP server** — exposes the knowledge base as tools (`search_knowledge` / `get_page` / `ask` / `list_recent` / `ingest`) over stdio + HTTP, so any agent (Claude, etc.) can query and write back (`scripts/mcp-server.js`).
- **Health & honesty** — contradiction detection, append-only logs/journal, and scrapers that surface failures instead of silently faking success.

## Quick start

```bash
git clone <this-repo> && cd llm-knowledge-base
npm install

# 1. configure the LLM (any Anthropic-compatible endpoint)
cp .env.example .env        # then edit: MINIMAX_API_KEY=...

# 2. configure your sources
cp config/sources.example.json config/sources.json   # edit accounts/feeds/keywords

# 3. initialize
node scripts/save-digest.js init

# 4a. run the web + chat platform
npm run serve               # http://localhost:3000

# 4b. run the self-running daemon (scrape + compile on a schedule)
bash scripts/daemonctl.sh start
bash scripts/daemonctl.sh status   # health JSON
bash scripts/daemonctl.sh logs

# 4c. expose to agents as an MCP server
npm run mcp                 # stdio (local Claude)
npm run mcp:http            # HTTP on :3200 (remote agents)
```

Ask the knowledge base from the CLI:

```bash
node scripts/core.js ask "what did the AI labs ship this week?"
```

## The three surfaces

| Surface | Entry | For |
|---|---|---|
| **Web + Ask** | `npm run serve` → `:3000` | humans — browse the wiki, chat with it |
| **MCP** | `npm run mcp` (stdio) / `mcp:http` (:3200) | agents — Claude & others, via tools |
| **REST/SSE** | `GET /api/search`, `POST /api/chat` | programs |

All three call the same service layer (`scripts/core.js`).

## Configuration

- **`.env`** — `MINIMAX_API_KEY`, `MINIMAX_BASE_URL`, `MINIMAX_MODEL`. Works with any Anthropic-compatible API (MiniMax, Anthropic, etc.).
- **`config/sources.json`** — accounts, RSS/YouTube/XHS sources, paper categories, keyword lists.
- **`config/daemon.json`** — cron schedule, per-job toggles, health port, anti-block delays.
- **`config/config.json`** — anti-detection / rate-limit knobs.

## Architecture notes

- `scripts/cycle.js` — one full scrape→compile cycle (the orchestrator).
- `scripts/save-digest.js` — state, rotation, raw/wiki IO, index rebuild.
- `scripts/core.js` — KnowledgeCore: `search` / `getPage` / `ask` / `recent` / `ingest`, reused by every surface.
- `scripts/server.js` — web UI + `/api/chat` (SSE) + `/api/search`.
- `scripts/mcp-server.js` — MCP server.
- Compile runs an Anthropic-compatible agent (`claude -p` routed to your endpoint) over `raw/` → `wiki/`.

See `CLAUDE.md` for the full architecture and `docs/PLATFORM-PLAN.md` for the platform roadmap.

## Optional dependencies

- [bb-browser](https://www.npmjs.com/package/bb-browser) — Twitter/X scraping (reuses your Chrome login).
- `yt-dlp`, `pdftotext` — YouTube subtitles, PDF text extraction.
- [xiaohongshu-mcp](https://github.com/xpzouying/xiaohongshu-mcp) — Xiaohongshu (小红书) source.

Each source degrades gracefully if its tool isn't installed.

## License

MIT — see [LICENSE](LICENSE).
