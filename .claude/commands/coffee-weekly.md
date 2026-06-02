# Coffee × AI Weekly Compilation

Weekly compilation of coffee/milk tea industry intelligence from all sources. Run every Monday or on demand.

## Step 0: Context Loading

Read for session continuity:
- `wiki/_journal.md` (last 2 entries)
- `wiki/_learnings.md`
- `wiki/coffee/` — scan existing pages to know what's already covered

## Step 1: Collect from All Sources

### 1a. RSS feeds (no proxy needed)
```bash
node scripts/fetch-rss.js coffee_media
node scripts/fetch-rss.js china_fb
node scripts/fetch-rss.js coffee_tech
```

### 1b. YouTube subtitles
```bash
node scripts/fetch-youtube.js coffee
node scripts/fetch-youtube.js coffee_tech
```

### 1c. Twitter (bb-browser)
Already collected by regular `/project:digest` rotation. Read existing raw data:
```bash
ls raw/tweets/$(date +%Y-%m-%d)/ 2>/dev/null
```
Check for coffee_industry batch data from the past week.

### 1d. Xiaohongshu (requires xiaohongshu-mcp running)
```bash
node scripts/fetch-xiaohongshu.js
```
If xiaohongshu-mcp is not running, skip and note in journal.

## Step 2: Analyze Raw Data

### 2a. Read this week's raw data
```bash
ls raw/rss/$(date +%Y-%m-%d)/ raw/youtube/$(date +%Y-%m-%d)/ raw/xiaohongshu/$(date +%Y-%m-%d)/ 2>/dev/null
```

Read the JSON files. Extract:
- **Top stories**: Highest-impact news across all sources
- **New product launches**: Brand new products from Luckin, Starbucks, 喜茶, 奈雪, 霸王茶姬
- **Tech/AI intersection**: Any mention of AI, automation, digital, data in coffee/tea context
- **Industry trends**: Pricing, expansion, M&A, regulation
- **Consumer sentiment**: What XHS users are saying about new products

### 2b. Cross-reference with existing wiki
```bash
node scripts/search-index.js search "coffee"
node scripts/search-index.js search "luckin"
node scripts/search-index.js search "starbucks digital"
```

Identify: what's new vs what's already in the wiki.

## Step 3: Compile into Wiki

### 3a. Update existing coffee pages
For each relevant topic with an existing page in `wiki/coffee/`:
- Append under `### YYYY-MM-DD` with new findings
- Add `[[backlinks]]` to related pages

### 3b. Create new pages as needed
If a new topic appears 2+ times across sources, create `wiki/coffee/{slug}.md`:
- Specialty coffee trends → `wiki/coffee/specialty-coffee-trends.md`
- Brand analysis → `wiki/coffee/luckin-tech.md`, `wiki/coffee/starbucks-digital.md`
- Milk tea landscape → `wiki/coffee/milk-tea-landscape.md`
- Coffee × AI → `wiki/coffee/coffee-ai-intersection.md`

### 3c. Identify cross-domain connections
**This is the key differentiator.** Look for:
- AI techniques applicable to coffee operations (sentiment analysis, demand forecasting, personalization)
- Coffee industry problems that AI can solve (quality control, supply chain, customer experience)
- Patterns from Starbucks digital that other chains are adopting
- Consumer behavior signals from XHS that inform product strategy

Write cross-domain insights to `wiki/coffee/coffee-ai-intersection.md` with backlinks to both `wiki/concepts/` and `wiki/coffee/` pages.

## Step 4: Generate Weekly Brief

Append to `wiki/_daily/{date}.md` a `## Coffee × AI Weekly Brief` section:

```markdown
## Coffee × AI Weekly Brief — YYYY-MM-DD

### Top Stories
- [1-3 sentence summary of biggest story] [[coffee/page]]
- ...

### New Products
- 瑞幸: [product] — [consumer reaction from XHS]
- 喜茶: [product] — [reaction]

### Tech × Coffee
- [AI/digital development in coffee industry]
- [Cross-domain insight: how this connects to AI concepts]

### Signals to Watch
- [emerging trend or data point worth tracking next week]

### Sources
- RSS: {n} articles from {n} feeds
- YouTube: {n} videos from {n} channels
- Twitter: {n} accounts tracked
- XHS: {n} posts from {n} keywords
```

## Step 5: Rebuild + Log

```bash
node scripts/save-digest.js rebuild-index
node scripts/search-index.js build
node scripts/save-digest.js log coffee-weekly "{n} sources compiled, {n} pages updated, {n} new pages"
node scripts/save-digest.js journal "Coffee weekly: [brief narrative of key findings and cross-domain insights]"
```

## Step 6: Content Opportunities (Optional)

Based on this week's findings, suggest 2-3 content pieces:
- **Twitter Thread**: [topic + angle + target audience]
- **小红书 Post**: [topic + visual angle]
- **公众号 Article**: [deep dive topic]
- **YouTube Video**: [if topic warrants 10+ min treatment]

Append suggestions to `wiki/content-log/content-ideas.md`.
