# Ingest External Content

Ingest content from any source into the knowledge base. This is the universal entry point for cross-agent writeback.

## Input

The user's input is: $ARGUMENTS

If $ARGUMENTS is empty, ask the user what they'd like to ingest.

## Steps

### 1. Determine Source and Domain

Identify:
- **Source agent/origin**: which agent or manual source (e.g., tigerFinTech, daily_tech_digest, manual reading, conversation insight)
- **Domain**: which wiki category it belongs to (companies, concepts, people, coffee, investing, reflection, content-log)
- **Content type**: raw data (JSON), wiki page content, or signal

### 2. Read Context

Read `wiki/_journal.md` (last entry) and `wiki/_learnings.md` for context on recent activity.

Read `wiki/_index.md` to check if related pages already exist.

### 3. Ingest

Based on content type:

**Raw data** (structured JSON from an agent):
```bash
echo '<json>' | node scripts/ingest.js raw <domain> <source>
```

**New wiki page** (article, analysis, insight):
- Determine the right `type/slug` based on content
- Format as markdown following wiki conventions (see CLAUDE.md)
- Write: `node scripts/ingest.js wiki <type> <slug> "<content>"`

**Append to existing page** (update, new finding):
- Read the existing page first
- Append under a dated `### YYYY-MM-DD` section
- Write: `node scripts/ingest.js append <type> <slug> "<content>"`

**Agent signal** (trade alert, publish event, metric):
```bash
node scripts/ingest.js signal <agent> <type> "<message>"
```

### 4. Cross-Reference

After ingesting, check if the content connects to existing wiki pages:
- Search for related pages: `node scripts/search-index.js search "<key terms>"`
- Add `[[backlinks]]` to connect new content to existing pages
- Update related pages if the new content adds context

### 5. Mandatory Writeback

1. **Log**: Already handled by ingest.js automatically
2. **Daily digest**: If the content is noteworthy, append a summary to today's digest
3. **Rebuild index**: `node scripts/save-digest.js rebuild-index && node scripts/search-index.js build`

### 6. Report

```
Ingested: <type>/<slug> from <source>
Action: created | appended | signal logged
Cross-refs: [[page1]], [[page2]]
Index: rebuilt
```
