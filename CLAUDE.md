# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Architecture

Personal knowledge base covering AI, coffee industry, investing, and personal reflection. Scrapes Twitter/X and academic papers, compiles into an interconnected wiki. Inspired by Karpathy's LLM Knowledge Base pattern.

```
config/sources.json → /digest (scrape) → raw/ (immutable JSON/PNG/PDF)
                                            ↓
                                       LLM compile
                                            ↓
                                       wiki/ (living .md knowledge base)
                                            ↓
                                  /ask (Q&A) + /lint (health check)
                                            ↓
                                     filed back into wiki/
```

### Data flow

- **raw/** is immutable — never modify, only append. One JSON file per account per scrape cycle.
- **wiki/** is LLM-maintained — humans rarely edit. Pages are created/updated incrementally, never rewritten from scratch.
- **wiki/_index.md** is the entry point — always read it first before any wiki operation. It lists all pages with one-line summaries.
- **Backlinks** use `[[type/slug]]` format (e.g. `[[companies/openai]]`, `[[concepts/ai-agents]]`).

### Rotation system

`state.json.currentRotation % 6` determines which account category to scrape each cycle:

| Rotation | Category | Accounts |
|----------|----------|----------|
| 0 | ai_labs | 10 |
| 1 | ai_leaders | 9 |
| 2 | ai_builders | 10 |
| 3 | ai_research + mixed | 5+5 |
| 4 | coffee_industry | 10 |
| 5 | milk_tea | 3 |
| 6 | investing | 1+ |

Full coverage completes every 7 cycles.

### Non-Twitter sources (separate from rotation)

| Source | Script | Schedule |
|--------|--------|----------|
| RSS feeds | `node scripts/fetch-rss.js` | daemon extras `scrapeCount%6==0` |
| YouTube | `node scripts/fetch-youtube.js` | daemon extras `%12==0` |
| Xiaohongshu | `node scripts/fetch-xiaohongshu.js` | daemon extras `%12==6`, requires MCP |
| **Product discovery** | `node scripts/product-intel.js discover` | daemon extras `%6==3`, requires MCP |
| **Product report** | `node scripts/product-intel.js report` | daemon extras `%24==12` |
| Papers | via `/project:papers` | Hourly with digest rotation |

### Proactive new-product discovery

The daemon auto-mines new products from coffee/tea brands (星巴克/瑞幸/喜茶/奈雪/霸王茶姬/Manner/蜜雪) — no manual asking. `product-intel.js discover` searches each brand's `新品/测评` keywords on Xiaohongshu, regex-extracts drink names from post titles (`extractProductNames`), and records them to `state-products.json` (the tracked-products list) with mention counts + source posts, writing brand wiki pages. Discovered products are then deepened via `collect` (reviews/comments) + `score` (sentiment), and surfaced in the weekly `report`. Wired into `cycle.js` extras + `getExtraSources` rotation, gated on XHS MCP health. CLI: `node scripts/product-intel.js discover|collect <slug>|score <slug>|report|list`.

## Commands

All custom commands are in `.claude/commands/`. Invoke with `/project:` prefix:

- `/project:digest` — scrape Twitter batch + compile into wiki.
- `/project:papers` — scrape arXiv/HuggingFace papers + download PDFs + compile. **No Chrome needed** — uses WebFetch + curl.
- `/project:compile` — compile raw/ into wiki/ without scraping (for manually imported data).
- `/project:ask {question}` — Q&A against the wiki. Reads _index.md to find relevant pages, synthesizes answer. **Mandatory writeback.**
- `/project:lint` — health check: broken backlinks, stale pages, missing entities, orphans. Pass `fix` arg to auto-fix.
- `/project:ingest {content}` — ingest external content from any source into the knowledge base. Universal entry point for cross-agent writeback.
- `/project:coffee-weekly` — weekly coffee/milk tea industry compilation from RSS, YouTube, Twitter, Xiaohongshu. Cross-analyzes with AI concepts.

## Daemon (self-running, built-in cron)

The knowledge base runs itself as a long-lived, **self-managing daemon** with an internal cron — no Claude session, `/loop`, launchd, or nohup required. The daemon detaches from the terminal and supervises itself in code. Modeled on the tigerFinTech APScheduler pattern (overrun protection, graceful shutdown, health endpoint, state tracking), implemented in Node with [`croner`](https://www.npmjs.com/package/croner).

```bash
npm install                              # one-time: installs croner
bash scripts/daemonctl.sh start          # detach + supervise (returns immediately)
bash scripts/daemonctl.sh status         # supervisor pid + live health JSON
bash scripts/daemonctl.sh logs           # tail today's log
bash scripts/daemonctl.sh stop           # graceful SIGTERM (drains in-flight cycle)
bash scripts/daemonctl.sh restart
bash scripts/daemonctl.sh foreground     # run in foreground for debugging (Ctrl-C to stop)
```

- **`scripts/daemon.js`** — three self-managing roles, no external process manager:
  - **bootstrap** (`node scripts/daemon.js`): spawns a `detached` supervisor, writes `daemon.pid`, exits — the supervisor reparents to PID 1, surviving terminal/shell close.
  - **supervisor**: respawns the worker if it ever crashes (exponential backoff, capped 30s; resets after a stable 60s run). This replaces launchd's `KeepAlive`.
  - **worker**: croner schedule (`config/daemon.json` → `schedule.cron`, default `0 * * * *` hourly, TZ Asia/Shanghai). `protect:true` prevents overlapping cycles (= APScheduler `max_instances=1`). SIGINT/SIGTERM wait up to 30s for an in-flight cycle. `uncaughtException`/`unhandledRejection` are logged, not fatal. Health HTTP endpoint at `http://127.0.0.1:3100/health` (also `/run` to trigger a manual cycle). Logs to `logs/daemon-YYYY-MM-DD.log`.
  - To survive **reboot**, add `bash scripts/daemonctl.sh start` to a login item / shell profile (no launchd plist by design).
- **xiaohongshu-mcp auto-start** — `daemonctl.sh start` calls `ensure_xhs_mcp()` first: checks `http://localhost:18060/health`, and if the body is empty/unreachable it launches the MCP (`cd ~/xiaohongshu-mcp && go run . -port :18060 -headless true`), then polls health for up to 90s. **Use `go run .` (whole package), NOT `go run main.go`** — the latter fails with `undefined: NewXiaohongshuService` / `NewAppServer` because those symbols live in sibling `.go` files of `package main`.
- **XHS login** — the MCP must be logged in for searches to return data. Login: `cd ~/xiaohongshu-mcp && COOKIES_PATH="$PWD/cookies.json" go run . -port :18060 -headless false`, then `GET /api/v1/login/qrcode` → scan with the Xiaohongshu app **and tap 确认登录 on the phone**. Set `COOKIES_PATH` so the cookie persists to a stable path across restarts. **Each `/login/qrcode` call spawns a fresh browser+goroutine** — generate ONE QR and scan that one; re-calling the endpoint makes the user scan a stale browser. Check `GET /api/v1/login/status` (`is_logged_in`). **The XHS session expires server-side periodically (anti-scraping) even with a persisted cookie**, so re-login is needed every so often — it cannot be fully automated. The cycle gates XHS on **health AND `is_logged_in`** (`xhsReady()` in cycle.js); a logged-out MCP logs `MCP LOGGED OUT — scan QR to re-login` and skips, never faking `ok`.
- **Anti-block throttle** (`config/config.json` → `antiDetection.xiaohongshu`): `minDelaySeconds`/`maxDelaySeconds` (default 20–45s between XHS searches), `maxKeywordsPerCycle` (5 — `fetch-xiaohongshu.js` rotates through the full keyword list via a persisted `kwOffset`, never bursting all ~20 at once), `maxBrandsPerCycle` (2 — `product-intel.js discover` rotates brands via `brandOffset`). `getExtraSources` spaces XHS jobs so `products` (cycle %12==0) and `xiaohongshu` (%12==6) never hit XHS in the same cycle. Bursting is what gets the session blocked/invalidated — keep these conservative.
- **Papers** — `cycle.js fetchPapers` uses the arXiv Atom API. **Must be `https://export.arxiv.org` with `curl -sL`** — arXiv 301-redirects http→https, and without `-L` curl returns an empty body → 0 papers every cycle (silent). PDFs likewise `https://arxiv.org/pdf/...` with `-L`.
- **`scripts/cycle.js`** — one full cycle (`runCycle()`), the deterministic glue that used to live in the `/loop` prompt: validate → Twitter (bb-browser, rotation batch, anti-detect delays) → papers (arXiv Atom API via curl + PDF download) → extras (RSS/YouTube/XHS per `getExtraSources`) → **compile** → rebuild-index + search → `scrapeCount`/`currentRotation`++ → log. CLI flags: `--no-compile`, `--twitter-only`, `--papers-only`.
- **Compile via MiniMax** — the LLM step shells out to `claude -p --dangerously-skip-permissions` with `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN` routed to MiniMax's Anthropic-compatible endpoint (model `MiniMax-M2.7`). Config in `.env` (`MINIMAX_API_KEY`, `MINIMAX_BASE_URL`, `MINIMAX_MODEL`) — gitignored. Toggle with `config/daemon.json` → `compile.enabled`.
- **`config/daemon.json`** — cron expr, timezone, per-job toggles (`twitter`/`papers`/`extras`/`compile`), compile timeout, health port, proxy, `runOnStart`.

## Hourly Loop Job (legacy — superseded by the daemon)

**Important**: `/project:` commands cannot be used directly in `/loop` or CronCreate prompts (they are project commands, not built-in skills). Instead, use a full task description as the prompt.

To start the hourly scrape loop via `/loop`:
```
/loop 60m Execute a full scrape+compile cycle. STEP 0: run node scripts/save-digest.js validate && node scripts/save-digest.js batch-info to get batch (includes extraSources). PART 1 Twitter (bb-browser): for each handle from batch-info, run node scripts/save-digest.js scrape-account {handle} with random 4-12s delays between. scrape-account auto-deduplicates. If no_ct0 error: skip Twitter. PART 2 Papers (WebFetch+curl, no Chrome): use paper sources from batch-info, WebFetch arxiv listing+abstracts, curl PDFs with proxy http://127.0.0.1:1087 to raw/papers/{date}/pdfs/. PART 2.5 Extra Sources: check extraSources from batch-info. If contains "rss": run node scripts/fetch-rss.js coffee_media && node scripts/fetch-rss.js china_fb && node scripts/fetch-rss.js coffee_tech. If contains "youtube": run node scripts/fetch-youtube.js coffee && node scripts/fetch-youtube.js coffee_tech. If contains "xiaohongshu": check curl -s http://localhost:18060/health, if OK run node scripts/fetch-xiaohongshu.js, else skip. PART 3 Compile: update wiki pages, daily digest, rebuild index with node scripts/save-digest.js rebuild-index, then update state.json (increment scrapeCount and currentRotation, then saveState). PART 4 Log+Journal: run node scripts/save-digest.js log and journal.
```

## Twitter Scraping (bb-browser)

Twitter is scraped via **bb-browser** CLI, not Chrome extension. bb-browser reuses Chrome's login cookies to call Twitter API directly — no extension, no WebSocket, no connection issues.

```bash
bb-browser site twitter/tweets {handle} 10   # returns structured JSON
bb-browser site twitter/user {handle}         # returns profile info
```

**Setup** (one-time):
```bash
npm install -g bb-browser
bb-browser site update                        # install 126 community adapters
bb-browser open https://x.com/login           # login in Chrome (one-time)
```

**Anti-detection**: random 4–12s delays between accounts, max 10 per cycle.

**If "No ct0 cookie"**: login expired → `bb-browser open https://x.com/login` to re-login.

## Chrome Browser Tools (optional, for screenshots only)

Chrome extension tools (claude-in-chrome MCP) are optional. Only used for screenshots if available. Load via ToolSearch before use. Not required for core scraping.

## Scripts

`scripts/save-digest.js` — Node.js utilities, importable or used via CLI:
- CLI: `node scripts/save-digest.js init|rebuild-index|stats|save-state|validate|scrape-account|batch-info|log|journal|learning`
- `scrape-account <handle>` — scrape one Twitter account via bb-browser, auto-dedup against seenTweets, save to raw/
- `batch-info` — print current rotation batch (which accounts to scrape) and paper sources
- `log <operation> <summary>` — append to `wiki/log.md` (chronological operations record)
- `journal <narrative>` — append to `wiki/_journal.md` (session narrative for continuity)
- `learning <insight>` — append to `wiki/_learnings.md` (reusable cross-session insights)
- `saveState(state)` does NOT auto-increment scrapeCount — callers must set it explicitly before calling
- Key exports: `loadState`, `saveState`, `patchState`, `markSeen`, `saveRawTweets`, `saveRawPapers`, `getRotationBatch`, `getPaperSources`, `loadRawTweets`, `loadRawPapers`, `wikiPageExists`, `readWikiPage`, `writeWikiPage`, `appendToDailyDigest`, `appendToLog`, `appendToJournal`, `appendToLearnings`, `rebuildIndex`, `slugify`, `validateConfig`, `atomicWrite`, `safeJsonParse`

`scripts/compile.js` — Entity matching and compile planning:
- CLI: `node scripts/compile.js plan|analyze-tweets|analyze-papers|suggest|entity-index [date]`
- `plan [date]` — **Run before compiling.** Analyzes raw data, maps to wiki pages, outputs which pages to update, paper matches, and suggested new pages. Use this output to guide the compile step instead of manually deciding.
- `analyze-tweets [date]` — per-file entity matching for tweets
- `analyze-papers [date]` — per-paper concept matching
- `suggest [date]` — keywords appearing 2+ times without a concept page
- `entity-index` — dump the full keyword→wiki page mapping

`scripts/extract-papers.js` — PDF abstract extraction:
- CLI: `node scripts/extract-papers.js [date]`
- Reads paper metadata JSONs + extracts text from PDFs via `pdftotext`
- Outputs consolidated `raw/papers/{date}/extracted.json` with abstracts + PDF first-page text

`scripts/search-index.js` — TF-IDF search index:
- `node scripts/search-index.js build` — rebuild index → `wiki/_search.json`
- `node scripts/search-index.js search "query"` — search wiki, return top results with scores
- **Run `build` after each compile** to keep index fresh. The `/ask` command uses this.

`scripts/ingest.js` — Universal ingest API for cross-agent writeback:
- CLI: `node scripts/ingest.js raw|wiki|append|digest|log|signal`
- Used by `integrations/*.sh` scripts and other agents
- All ingests auto-log to `wiki/log.md`
- Key exports: `ingestRaw`, `ingestWikiPage`, `appendToWikiPage`, `ingestSignal`

`scripts/fetch-rss.js` — RSS feed fetcher:
- CLI: `node scripts/fetch-rss.js [category|list|all]`
- Categories: `coffee_media`, `china_fb`, `coffee_tech`
- Auto-deduplicates via `state-rss.json`, saves to `raw/rss/{date}/`
- Pure Node.js, no dependencies, follows redirects

`scripts/fetch-youtube.js` — YouTube subtitle/metadata collector:
- CLI: `node scripts/fetch-youtube.js [category|list|all]`
- Categories: `coffee`, `coffee_tech`
- Uses yt-dlp + proxy, fetches metadata + auto-generated subtitles
- Saves to `raw/youtube/{date}/`, dedup via `state-youtube.json`

`scripts/fetch-xiaohongshu.js` — Xiaohongshu content collector:
- CLI: `node scripts/fetch-xiaohongshu.js [list|single <keyword>]`
- Requires xiaohongshu-mcp running at localhost:18060
- Searches configured keywords, saves to `raw/xiaohongshu/{date}/`
- Start MCP: `cd ~/xiaohongshu-mcp && go run main.go -port :18060 -headless true`

`scripts/check-contradictions.js` — Contradiction detection:
- CLI: `node scripts/check-contradictions.js extract|all|log`
- `extract <type/slug>` — extract factual claims (numbers, prices, dates) from a page
- `all` — extract all claims across wiki (currently 190 claims across 26 pages)
- `log <page> <old_claim> <new_data> [resolution]` — record a contradiction to `wiki/_contradictions.md`
- Key exports: `extractClaims`, `extractFromPage`, `extractAll`, `logContradiction`

`scripts/archive.js` — Monthly raw data archival:
- `node scripts/archive.js [--dry-run]` — compress raw dirs older than 30 days into tar.gz, move old daily digests

`scripts/serve.js` — **legacy** wiki web UI (dark Obsidian theme). Superseded by `server.js`; kept as `npm run serve:legacy`.

## Knowledge Platform (web + chat + MCP)

The knowledge base is exposed to humans / agents / programs through one shared service layer. See `docs/PLATFORM-PLAN.md` for the roadmap.

- **`scripts/core.js` — KnowledgeCore** (the single service layer; every surface reuses it):
  - `search(query, k)` — TF-IDF + CJK bigram over `_search.json`
  - `getPage(slug)` / `readIndex()` / `recent(n)`
  - `ask(question, {onToken, history, k})` — **LLM + wiki chatbot, NOT RAG** (Karpathy "compile don't retrieve" pattern): retrieves top-K wiki pages → feeds full text to MiniMax-M3 → streams a cited answer. MiniMax is a reasoning model: SSE emits `thinking_delta` then `text_delta` — only `text_delta` is the answer. Direct fetch to `https://api.minimaxi.com/anthropic/v1/messages`, **no proxy needed**.
  - CLI: `node scripts/core.js search "q" | ask "question"`
- **`scripts/server.js` — unified web + API server** (`npm run serve`, port 3000, supersedes serve.js):
  - Claude warm-editorial UI (cream `#faf9f5` / clay `#d97757` / serif headings), 3-pane: sidebar file-tree · reader · **✦ Ask chat panel**, responsive
  - `POST /api/chat` — SSE streaming chatbot (`data: {t:'token'|'done'|'error', ...}`)
  - `GET /api/search?q=` — JSON; `GET /:slug` — rendered wiki page
- **`scripts/mcp-server.js` — MCP server** for external agents (`@modelcontextprotocol/sdk`):
  - Tools: `search_knowledge` / `get_page` / `ask` / `list_recent` / `ingest`
  - `npm run mcp` → stdio (local Claude); `npm run mcp:http` → HTTP on :3200 (remote agents via tunnel)
  - Project `.mcp.json` registers it so Claude sessions in this repo get the tools. Global: `claude mcp add knowledge-base -- node <abs>/scripts/mcp-server.js`
- **Not yet done (P4)**: auth (human session/password + agent API keys + rate limit) and A2A. Until then `/api/chat` and the MCP HTTP transport are **unauthenticated** — do not expose publicly without P4.

## Cross-Agent Integration (Second Brain)

This knowledge base is the central "second brain" for all personal agents. Every agent writes back insights here; every agent can read from here.

### Architecture

```
tigerFinTech ──→ investing/     (trades, market analysis)
sh-realestate ──→ investing/    (real estate data, weekly reports)
daily_tech_digest ──→ content-log/  (published articles, metrics)
mobile_use ──→ content-log/     (tweets, engagement)
claude-code video ──→ content-log/ + concepts/  (published videos, teaching insights)
SentimentGrowthAI ──→ coffee/   (Luckin review analysis)
                                    ↕
                        wiki/ (interconnected pages)
                                    ↕
          All agents can read via: node scripts/search-index.js search "query"
```

### Integration Scripts

`integrations/*.sh` — Shell scripts for each agent to write back to the knowledge base:

- `integrations/tigerfintech.sh [trade|analysis|portfolio] <msg>` — trade signals, market analysis
- `integrations/daily-tech.sh [published|draft|metrics] <args>` — WeChat article tracking
- `integrations/sh-realestate.sh [snapshot|insight|weekly] <data>` — real estate data
- `integrations/mobile-use.sh [published|metrics|idea] <args>` — Twitter content tracking
- `integrations/claude-code-video.sh [published|insight|topic] <args>` — video tutorial tracking

### Universal Ingest API

`scripts/ingest.js` — programmatic API for any agent:

```bash
# Raw data ingestion (pipe JSON via stdin)
echo '{"data":...}' | node scripts/ingest.js raw <domain> <source>

# Create/update wiki page
node scripts/ingest.js wiki <type> <slug> "<content>"
node scripts/ingest.js append <type> <slug> "<content>"

# Agent signal (logged + daily digest)
node scripts/ingest.js signal <agent> <type> "<message>"
```

### How Agents Should Integrate

1. **After every meaningful output** (trade, publish, analysis): call the integration script or ingest API
2. **Before starting work**: search the wiki for relevant context (`node scripts/search-index.js search "topic"`)
3. **Cross-pollinate**: coffee insights should inform content topics; market observations should inform investing pages; teaching insights should update concept pages

## Core Principles (Karpathy LLM Wiki pattern)

1. **Writeback is mandatory.** Every valuable answer, analysis, or connection discovered MUST be written back to the wiki. Knowledge that stays in chat history is lost. The wiki is the only thing that compounds.
2. **Compile, don't just retrieve.** Don't re-derive knowledge from raw sources on every query. Compile conclusions into wiki pages once, then keep them updated incrementally.
3. **Log everything.** `wiki/log.md` is the chronological record of all operations. `wiki/_journal.md` captures session narratives. `wiki/_learnings.md` captures reusable insights. Read journal + learnings at the START of every session.
4. **Ideas outrank code.** The wiki (decisions, frameworks, analysis) is more valuable than the scripts that generate it. Protect and enrich the wiki above all.
5. **Flag contradictions.** When new data conflicts with existing wiki claims (price changes, reversed decisions, superseded benchmarks), log to `wiki/_contradictions.md` via `node scripts/check-contradictions.js log` and mark the page with `> ⚠️ Updated:`. Never silently overwrite — make the change visible.

## Robustness

- **Atomic writes**: all file writes go to `.tmp` then `rename()` — no partial writes on crash
- **State backup**: `state.json.bak` created before every update; `loadState()` auto-recovers from backup if primary is corrupted
- **Config validation**: `node scripts/save-digest.js validate` — run before every cycle
- **bb-browser auto-install**: if missing, `npm install -g bb-browser && bb-browser site update`
- **Login detection**: "No ct0 cookie" → skip Twitter, log error for user to re-login
- **Per-account resilience**: 0-tweet or error accounts are skipped, rest continue
- **Partial save**: state saved every 3 accounts to prevent data loss on crash
- **Compile resilience**: malformed raw JSON files are skipped; index rebuild always runs even after partial compile

## Wiki page conventions

- Company pages: `wiki/companies/{slug}.md` — metadata block, Overview paragraph, `## Recent Activity` with `### YYYY-MM-DD` subsections, `## Key Products`, `## Related` with backlinks.
- Concept pages: `wiki/concepts/{slug}.md` — Definition, `## Key Developments` with dated subsections, `## Related Companies/Concepts`.
- Coffee pages: `wiki/coffee/{slug}.md` — industry topics, brand analysis, coffee × tech intersections. Same append-only pattern.
- Investing pages: `wiki/investing/{slug}.md` — market observations, stock/real estate analysis, investment philosophy notes.
- Reflection pages: `wiki/reflection/{slug}.md` — personal insights, meditation notes, career reflections. Manually curated.
- Content log: `wiki/content-log/{slug}.md` — published content tracking across platforms (公众号, Twitter, LinkedIn) with engagement data.
- Log: `wiki/log.md` — append-only, one `## [date] operation | summary` per entry. Grepable.
- Journal: `wiki/_journal.md` — session-by-session narrative. Read at start of every session.
- Learnings: `wiki/_learnings.md` — bullet list of reusable insights. Read at start of every compile.
- When updating existing pages: **append** under the dated section, never remove existing content.
- Create a concept page when a term appears 2+ times across tweets.
- Timeline entries go in `wiki/timeline/model-releases.md` as table rows.
