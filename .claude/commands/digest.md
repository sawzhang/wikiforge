# Knowledge Base Digest: Scrape + Compile

Execute one full scrape→compile cycle. Twitter via **bb-browser CLI**, Papers via **WebFetch + curl**.

## Step 0: Pre-flight + Context Loading

```bash
node scripts/save-digest.js validate
node scripts/save-digest.js batch-info
```

If validate fails: STOP and report.

`batch-info` returns the current Twitter batch (accounts to scrape) and paper sources.
Read its output to determine what to scrape this cycle.

**Read context files for session continuity:**
- Read `wiki/_journal.md` (last 2-3 entries) — what happened in previous sessions
- Read `wiki/_learnings.md` — reusable insights to apply this session
- Read `wiki/log.md` (last 5 entries via grep) — recent operations timeline

## Step 1: Twitter Scrape (bb-browser)

### 1a. Verify bb-browser
```bash
bb-browser --version
```
If not installed: `npm install -g bb-browser && bb-browser site update`

### 1b. Scrape each account (with auto-dedup)
For each account handle from `batch-info`:
```bash
node scripts/save-digest.js scrape-account {handle}
```

This command:
- Calls `bb-browser site twitter/tweets {handle} 10`
- Auto-deduplicates against `state.seenTweets`
- Saves to `raw/tweets/{date}/{handle}.json` (atomic write)
- Marks new tweet IDs as seen in state

**Between accounts**: `sleep $((RANDOM % 8 + 4))` (4-12s random delay)

If `scrape-account` returns `"error": "no_ct0"`: Twitter login expired. Log error, skip all remaining Twitter, proceed to Papers.

If it returns `"error": "scrape_failed"`: skip this account, continue to next.

Every 3 accounts: `node scripts/save-digest.js save-state` to checkpoint.

## Step 2: Papers Scrape (WebFetch + curl)

### 2a. Fetch arXiv listing
Use paper sources from `batch-info` output:
```
WebFetch(url: "https://arxiv.org/list/{category}/recent", prompt: "Extract papers matching keywords...")
```

Filter by `papers.filter_keywords` from `config/sources.json`. Dedup against `state.seenPapers`.

### 2b. Fetch abstracts (top 3-5)
```
WebFetch(url: "https://arxiv.org/abs/{id}", prompt: "Extract abstract, date, comments, categories")
```
Max 5 per cycle. If any fails, skip remaining.

### 2c. Download PDFs
```bash
for id in {filtered_ids}; do
  [ -f "raw/papers/{date}/pdfs/${id}.pdf" ] && continue
  curl -sL --proxy http://127.0.0.1:1087 -o "raw/papers/{date}/pdfs/${id}.pdf" "https://arxiv.org/pdf/${id}" -w "%{http_code}"
  sleep $((RANDOM % 5 + 3))
done
```
If 429: wait 60s, retry remaining.

### 2d. Save raw data
Save to `raw/papers/{date}/arxiv-{category}-{timestamp}.json`

## Step 2.5: Extra Sources (RSS / YouTube / Xiaohongshu)

Check `batch-info` output for `extraSources` array. Run the corresponding scripts:

- If `extraSources` contains `"rss"` (every 6 cycles):
  ```bash
  node scripts/fetch-rss.js coffee_media
  node scripts/fetch-rss.js china_fb
  node scripts/fetch-rss.js coffee_tech
  ```

- If `extraSources` contains `"youtube"` (every 12 cycles):
  ```bash
  node scripts/fetch-youtube.js coffee
  node scripts/fetch-youtube.js coffee_tech
  ```

- If `extraSources` contains `"xiaohongshu"` (every 12 cycles, offset by 6):
  First check if xiaohongshu-mcp is running: `curl -s http://localhost:18060/health`
  If running:
  ```bash
  node scripts/fetch-xiaohongshu.js
  ```
  If not running: skip and note in journal.

- If `extraSources` contains `"discover"` (every 24 cycles):
  ```bash
  node scripts/discover-accounts.js scan ai
  node scripts/discover-accounts.js enrich
  node scripts/discover-accounts.js suggest
  ```
  Review suggestions. If any account has 3+ appearances and 10K+ followers, consider adding to sources.json.

If `extraSources` is empty, skip this step.

## Step 3: Compile into Wiki

### 3a. Generate compile plan
```bash
node scripts/compile.js plan
```
This tells you exactly which pages to update and what sources map to each. Follow it.

### 3b. Update pages from plan
For each entry in `pagesToUpdate`:
- Read the wiki page, append under `### {date}` in `## Recent Activity`
- Use the matched sources (tweets/papers) to write concise bullet points
- Add `[[type/slug]]` backlinks for cross-referenced entities

### 3c. Create suggested pages
For entries in `suggestedNewPages` with 3+ mentions, create new concept pages.

### 3d. Update daily digest (bilingual)
Append summary to `wiki/_daily/{date}.md`. The digest should be **bilingual**:
- First write the English section with full details
- Then add a `## 中文摘要` section with a concise Chinese summary of key highlights

Example format:
```markdown
## Cycle N — {category} + {paper_source}

### Twitter Highlights
- **[[companies/openai]]**: Codex plugins, $122B funding...

### Papers
- **Paper Title (ID)** — one-line summary. [[concepts/...]]

## 中文摘要

本轮抓取 {category} 批次，共 {n} 个账号。

**重点动态：**
- OpenAI：发布 Codex 插件集成，完成 $1220亿融资
- Google DeepMind：发布 Gemma 4 开源模型系列
...

**论文：**
- 推测解码优化 (GOOSE) — 1.9-4.3x 无损加速
...
```

### 3e. Extract paper summaries + rebuild index
```bash
node scripts/extract-papers.js
node scripts/save-digest.js rebuild-index
node scripts/search-index.js build
```

## Step 4: Update State

```javascript
const {loadState, saveState, markSeen} = require('./scripts/save-digest.js');
const state = loadState();
state.currentRotation++;
state.scrapeCount++;
// markSeen already called by scrape-account, but add paper IDs:
markSeen(state, null, newPaperIds);
saveState(state);
```

Note: `saveState` does NOT auto-increment scrapeCount — callers must set it explicitly.

## Step 5: Log + Journal

**Mandatory** — every digest cycle must leave traces:

1. **Log**: `node scripts/save-digest.js log digest "Rotation {r} ({category}): {n} tweets, {n} papers, {n} pages updated"`
2. **Journal**: `node scripts/save-digest.js journal "{narrative: what was scraped, key findings, any notable tweets or papers, surprises}"`
3. **Learnings** (if applicable): `node scripts/save-digest.js learning "{reusable insight}"`

Read `wiki/_journal.md` and `wiki/_learnings.md` at the START of each session (Step 0) for continuity.

## Step 6: Report

```
Scrape #{n} | Rotation {r}: {category} | Papers: {source}
Twitter (bb-browser): {scraped}/{total} accounts, {new} new tweets ({deduped} deduped)
Papers (WebFetch): {found} total, {filtered} filtered, {new} new
Wiki: {companies}C {concepts}K {people}P {coffee}☕ {investing}📈 pages, ~{words} words
Log/journal updated.
```

## Error Recovery

| Error | Action |
|-------|--------|
| bb-browser not installed | `npm install -g bb-browser && bb-browser site update` |
| "No ct0 cookie" | Log error, skip all Twitter. User must login manually |
| Account returns 0 tweets | Normal, continue |
| bb-browser JSON invalid | Skip account, log warning |
| WebFetch fails | Retry once, skip source |
| curl PDF 429 | Wait 60s, retry. Stop if persists |
| Compile error | Save partial, rebuild index anyway |
