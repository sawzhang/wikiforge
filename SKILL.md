# AI Digest - Knowledge Base Skill

A personal AI knowledge base that scrapes Twitter/X via Chrome browser automation, compiles raw data into an interconnected wiki, and accumulates knowledge over time. Inspired by Karpathy's LLM Knowledge Base architecture.

## Architecture

```
Sources (Twitter, Blogs)
    ↓ scrape
raw/              ← immutable source data (tweets JSON, screenshots, blog HTML)
    ↓ compile (LLM)
wiki/             ← living knowledge base (.md files, backlinks, index)
    ↓ query / lint / output
answers, reports  → filed back into wiki
```

## Commands

| Command | Purpose | Trigger |
|---------|---------|---------|
| `/digest` | Scrape Twitter + compile one cycle | Manual or `/loop 60m /digest` |
| `/papers` | Scrape arXiv/HuggingFace papers + compile | Manual or combined with digest |
| `/compile` | Compile raw/ into wiki/ (no scrape) | After manual data import |
| `/ask` | Q&A against the wiki | Ad-hoc queries |
| `/lint` | Health check the wiki | Periodic maintenance |

## Directory Structure

```
raw/
  tweets/{date}/          ← scraped tweet JSON per account per cycle
  screenshots/{date}/     ← page screenshots
  blogs/{date}/           ← blog article content
  papers/{date}/          ← scraped paper JSON from arXiv/HuggingFace

wiki/
  _index.md               ← master index (LLM-maintained, always read first)
  _daily/
    {YYYY-MM-DD}.md       ← daily digest (aggregated view of the day)
  companies/
    {slug}.md             ← one page per company (persistent, updated incrementally)
  concepts/
    {slug}.md             ← one page per AI concept (persistent, grows over time)
  people/
    {slug}.md             ← one page per notable person
  timeline/
    model-releases.md     ← chronological model launch log
```

## Phase 1: Scrape (Data Ingest)

### 1.1 Initialize
1. Load `config/sources.json` for account list and keywords
2. Load `config/config.json` for settings
3. Load `state.json` for dedup state and rotation counter
4. Determine batch: `currentRotation % 4` selects category

### 1.2 Scrape Twitter Profiles (bb-browser CLI)

**bb-browser** is a CLI tool that reuses Chrome's login cookies to access Twitter API directly. No Chrome extension or WebSocket connection needed.

For each account in this cycle's batch:
```bash
bb-browser site twitter/tweets {handle} 10 > raw/tweets/{date}/{handle}.json
sleep $((RANDOM % 8 + 4))   # random 4-12s anti-detection delay
```

Returns structured JSON with: id, type, author, text, likes, retweets, replies, created_at, url.

**Prerequisites**: `npm install -g bb-browser && bb-browser site update`. Must be logged into x.com in Chrome (one-time).

**Error**: If "No ct0 cookie" → login expired, user must run `bb-browser open https://x.com/login`.

### 1.3 Scrape Twitter Search

bb-browser doesn't have a search adapter. Search queries are skipped for now.

### 1.4 Rotation Schedule

| Rotation | Category | Accounts | Searches |
|----------|----------|----------|----------|
| 0 | ai_labs | 10 | 2 |
| 1 | ai_leaders | 9 | 3 |
| 2 | ai_builders | 10 | 3 |
| 3 | ai_research + mixed | 5+5 | 2 |

## Phase 1.5: Scrape Papers (/papers command)

Separate from Twitter scraping. **No Chrome dependency** — uses WebFetch + curl.

### Sources (rotated by scrapeCount % 3)

| Cycle | Sources |
|-------|---------|
| 0 | arXiv cs.AI + HuggingFace Papers |
| 1 | arXiv cs.CL + arXiv cs.MA |
| 2 | arXiv cs.LG + 1 keyword search |

### arXiv Scraping (via WebFetch)
- `WebFetch(url: "arxiv.org/list/{category}/recent")` — static HTML, reliable
- Extract paper titles and IDs, filter by `papers.filter_keywords`
- For top 3-5 papers: `WebFetch(url: "arxiv.org/abs/{id}")` for abstract
- **Download PDFs** via `curl` (not Chrome):
  ```bash
  curl -sL --proxy http://127.0.0.1:1087 -o "raw/papers/{date}/pdfs/{id}.pdf" "https://arxiv.org/pdf/{id}"
  ```
- **Rate limit**: max 5 abstract fetches, 3-8s random delay between all requests
- PDFs stored at `raw/papers/{date}/pdfs/{arxiv_id}.pdf`

### HuggingFace Papers (via WebFetch, best-effort)
- `WebFetch(url: "huggingface.co/papers")` — JS-heavy, may return partial/empty
- If empty: skip gracefully (HF papers also on arXiv, coverage maintained)
- Filter: upvotes >= 5 OR title matches keywords

### Dedup
- `state.seenPapers`: arXiv ID → timestamp (pruned after 30 days)

## Phase 2: Compile (raw → wiki)

This is the core knowledge accumulation step. After scraping, the LLM processes raw data and updates the wiki.

### 2.1 Read Current Wiki State
1. Read `wiki/_index.md` to understand existing wiki structure
2. Note which entity pages already exist

### 2.2 Update Entity Pages

For each account/company that had new tweets:

**Company pages** (`wiki/companies/{slug}.md`):
- If page exists: read it, append new information under a dated section
- If page doesn't exist: create it with template:
  ```markdown
  # {Company Name}
  
  **Twitter**: [@{handle}](https://x.com/{handle})
  **Category**: {lab|startup|platform}
  **Website**: {url}
  
  ## Overview
  {One paragraph summary, updated as knowledge grows}
  
  ## Recent Activity
  ### {YYYY-MM-DD}
  - {tweet summary with link}
  
  ## Key Products & Models
  - {list, updated incrementally}
  
  ## Related
  - [[concept-name]] - connection description
  - [[person-name]] - role at company
  ```

**People pages** (`wiki/people/{slug}.md`):
- Same pattern: create or update incrementally
- Track role, affiliation, notable statements

### 2.3 Update Concept Pages

Scan new tweets for AI concepts mentioned (match against keywords in sources.json):
- If concept page exists: add new data points, examples, references
- If concept page doesn't exist and mentioned 2+ times: create it
- Template:
  ```markdown
  # {Concept Name}
  
  ## Definition
  {Brief explanation}
  
  ## Key Developments
  ### {YYYY-MM-DD}
  - {what happened, who said it, link}
  
  ## Related Companies
  - [[company]] - how they use/develop this
  
  ## Related Concepts
  - [[other-concept]] - relationship
  ```

### 2.4 Update Timeline

If any tweets announce model releases, product launches, or major events:
- Append row to `wiki/timeline/model-releases.md`

### 2.5 Generate Daily Digest

Create or update `wiki/_daily/{YYYY-MM-DD}.md`:
- Aggregate all new information from this scrape cycle
- Organized by section: Breaking News, Research, Products, Industry, Trends
- Link to updated entity/concept pages using `[[backlinks]]`
- If page exists (multiple scrapes same day): append new section with timestamp

### 2.6 Rebuild Index

Update `wiki/_index.md`:
- List all company pages with one-line latest status
- List all people pages with role
- List all concept pages with brief definition
- List recent daily digests (last 7 days)
- This is the LLM's "table of contents" for future Q&A

### 2.7 Backlinks

When updating any page, scan for mentions of other wiki pages and add `[[backlinks]]`:
- Company names → `[[companies/{slug}]]`
- Person names → `[[people/{slug}]]`
- Concept keywords → `[[concepts/{slug}]]`

## Phase 3: Q&A (/ask command)

1. Read `wiki/_index.md` to find relevant pages
2. Read the identified pages
3. Synthesize an answer
4. Save answer to `wiki/_daily/{date}.md` under "## Q&A" section (optional, if substantive)
5. If the answer reveals a gap, suggest creating a new concept page

## Phase 4: Lint (/lint command)

Health checks on the wiki:
1. **Broken links**: find `[[backlinks]]` that point to non-existent pages
2. **Stale pages**: company/people pages not updated in 7+ days
3. **Missing entities**: accounts in sources.json without a wiki page
4. **Orphan pages**: pages with no incoming backlinks
5. **Inconsistencies**: contradictory information across pages
6. **Suggestions**: new concept pages that should be created based on frequency of mentions

Output a report and optionally auto-fix issues.

## State Management

`state.json`:
```json
{
  "lastScrape": "ISO timestamp",
  "scrapeCount": 0,
  "currentRotation": 0,
  "seenTweets": { "hash": timestamp },
  "wikiStats": {
    "companies": 0,
    "concepts": 0,
    "people": 0,
    "dailyDigests": 0,
    "totalWords": 0
  }
}
```

Auto-prunes seenTweets older than 7 days.

## Error Handling

### bb-browser Connection
- If `bb-browser --version` fails: auto-install via `npm install -g bb-browser && bb-browser site update`
- If "No ct0 cookie": Twitter login expired. Log error, skip all Twitter, proceed to Papers
- If account returns 0 tweets: log warning, continue (may be handle migration)

### Per-Account Errors
| Error | Action |
|-------|--------|
| bb-browser returns error | Log warning, skip account, continue |
| JSON output invalid | Skip account, log warning |
| Rate limited | Wait 30s, retry once. Abort remaining if persists |

### Data Integrity
- **Atomic writes**: all file writes go to `.tmp` first, then rename (prevents corruption on crash)
- **State backup**: `state.json.bak` created before every state update
- **Corrupted state recovery**: loadState() tries state.json → state.json.bak → fresh defaults
- **Config validation**: `node scripts/save-digest.js validate` runs before every cycle
- **Partial save**: after every 3 accounts, save intermediate state to prevent data loss

### Compile Errors
- Malformed raw JSON: skip file, log warning, continue
- Wiki write fails: retry once, skip page on 2nd failure
- Index rebuild: always attempt even if compile partially failed

### Golden Rule
Never crash the loop. Always persist what you have. A partial result is better than no result.

## Loop Integration

```
/loop 60m /digest
```

Each hour: scrape a batch → compile into wiki → wiki grows richer over time.

After a full day (~24 cycles, 6 full rotations), the wiki should have:
- Pages for all 34 tracked accounts
- Concept pages for actively discussed topics
- A comprehensive daily digest
- Cross-linked knowledge graph viewable in Obsidian
