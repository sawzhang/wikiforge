# Scrape AI Agent Papers

Scrape recent papers from arXiv and HuggingFace, compile into wiki.
**No Chrome dependency** — uses WebFetch for page content, curl for PDF downloads.

## Step 0: Pre-flight

```bash
node scripts/save-digest.js validate
mkdir -p raw/papers/$(date +%Y-%m-%d)/pdfs
```

Read `state.json` for `seenPapers` dedup set (create field if missing).
Read `config/sources.json` → `papers` for source URLs and filter keywords.

## Step 1: Paper Source Rotation

Rotate through paper sources to avoid overloading:

| Cycle (scrapeCount % 3) | Sources |
|--------------------------|---------|
| 0 | arXiv cs.AI + HuggingFace Papers |
| 1 | arXiv cs.CL + arXiv cs.MA |
| 2 | arXiv cs.LG + 1 arXiv keyword search |

Read `state.scrapeCount % 3` to determine this cycle's sources.

## Step 2: Scrape arXiv (via WebFetch)

For each arXiv source in this cycle:

### 2a. Fetch listing page
```
WebFetch(
  url: "https://arxiv.org/list/{category}/recent",
  prompt: "Extract all paper entries from the most recent date. For each paper return: arXiv ID, title, authors (first 3), subjects/categories, and any comments. Only include papers whose title contains any of these keywords (case-insensitive): agent, agentic, tool use, function calling, planning, reasoning, chain of thought, code generation, autonomous, retrieval, RAG, context window, long context, benchmark, safety, alignment, fine-tuning, LoRA, quantization, multimodal, vision language, MCP, computer use, instruction following, RLHF, reward model, multi-agent. Return as a structured list with arXiv IDs."
)
```

If WebFetch fails: retry once. If still fails: skip this source, log warning.

### 2b. Parse results
From WebFetch response:
- Extract arXiv IDs, titles, authors, categories
- Dedup: skip papers whose arXiv ID is already in `state.seenPapers`
- Count keyword matches per paper to rank relevance

### 2c. Fetch abstracts for top papers
For the top 3-5 papers (by keyword match count):
```
WebFetch(
  url: "https://arxiv.org/abs/{id}",
  prompt: "Extract the full abstract text, submission date, comments field, and all subject categories."
)
```

**Rate limit**: max 5 abstract fetches per cycle. If any returns error, skip remaining.

### 2d. Download PDFs
For each paper that passed keyword filtering:
```bash
if [ ! -f "raw/papers/{date}/pdfs/{id}.pdf" ]; then
  curl -sL --proxy http://127.0.0.1:1087 \
    -o "raw/papers/{date}/pdfs/{id}.pdf" \
    "https://arxiv.org/pdf/{id}" \
    -w "%{http_code}"
  sleep $((RANDOM % 5 + 3))
fi
```

- Skip if PDF already exists
- Wait 3-8s between downloads (random, polite to arXiv)
- If returns non-200: retry once after 10s, skip on 2nd failure
- If 429 (rate limit): stop all downloads, wait 60s, try remaining
- Verify: `file {path}` should say "PDF document"
- Log: `[PDF] {id} - {size} - {title}`

### 2e. Save raw data
Save to `raw/papers/{date}/arxiv-{category}-{timestamp}.json`
Include `pdfPath` field for each paper with successful download.

## Step 3: Scrape HuggingFace Papers (if in rotation 0)

HuggingFace is JS-heavy but WebFetch can still extract structured data:

```
WebFetch(
  url: "https://huggingface.co/papers",
  prompt: "Extract paper entries visible on the page. For each paper return: title, upvote count, authors, abstract snippet if visible, arXiv link if available, GitHub/code link if available. Only include papers with upvotes >= 5 OR whose title matches: agent, agentic, tool use, reasoning, RAG, code generation, multimodal, benchmark, safety, alignment, fine-tuning."
)
```

If WebFetch returns empty/error (common with JS-heavy pages):
- This is expected — HuggingFace may not render fully
- Log warning and skip, do NOT fall back to Chrome
- HuggingFace papers also appear on arXiv, so coverage is maintained

For papers with arXiv links: download PDFs using same curl pattern as step 2d.
Save to `raw/papers/{date}/huggingface-{timestamp}.json`

## Step 4: Compile Papers into Wiki

### 4a. Update concept pages
For each scraped paper:
- Match title keywords against existing concept pages
- If concept page exists: append under `## Key Developments → ### {date} (Papers)`
- Format: `- **{title}** - {one-sentence summary}. {first 2 authors}. [paper](https://arxiv.org/abs/{id}) [pdf](raw/papers/{date}/pdfs/{id}.pdf)`

### 4b. Create new concept pages (if warranted)
If a keyword appears in 3+ paper titles but has no concept page yet:
- Create `wiki/concepts/{slug}.md` with Definition + papers as Key Developments

### 4c. Create paper-specific wiki pages (high-impact only)
If a paper has HuggingFace upvotes >= 20 OR abstract reveals major contribution:
- Create `wiki/concepts/{slugified-short-title}.md`
- Include: title, authors, abstract, key findings, related concepts with backlinks

### 4d. Update daily digest
Append a `### Papers` section to `wiki/_daily/{date}.md`:
```markdown
### Papers - {category}
- **{title}** - {one-line summary}. [[concepts/{slug}]] [paper]({url}) [pdf]({path})
```

### 4e. Rebuild index
```bash
node scripts/save-digest.js rebuild-index
```

## Step 5: Update State

Add all scraped paper arXiv IDs to `state.seenPapers` with current timestamp.
Save state via `node scripts/save-digest.js save-state`.

## Step 6: Report

```
Papers scrape complete (no Chrome needed)
Sources: {list of sources checked}
Papers found: {n} total, {n} after filtering, {n} new (not seen before)
Abstracts fetched: {n} | PDFs downloaded: {n} ({total_size}MB)
Wiki updated: {n} concept pages, {n} new paper pages
Daily digest: wiki/_daily/{date}.md
PDFs: raw/papers/{date}/pdfs/
Errors: {list or "none"}
```

## Error Recovery

| Error | Action |
|-------|--------|
| WebFetch fails on listing | Retry once. Skip source if persists |
| WebFetch fails on abstract | Skip abstract, keep title-only entry |
| HuggingFace WebFetch empty | Expected (JS-heavy). Skip, log warning |
| curl PDF 429 | Wait 60s, retry remaining. Stop if persists |
| curl PDF non-200 | Retry once after 10s. Skip on 2nd failure |
| JSON save fails | Retry once |
| No papers match keywords | Normal — report "0 relevant papers" and finish |
