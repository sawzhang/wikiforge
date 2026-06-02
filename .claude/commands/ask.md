# Ask the Wiki

Answer a question by researching the wiki knowledge base.

## Input

The user's question is: $ARGUMENTS

If $ARGUMENTS is empty, ask the user what they'd like to know.

## Steps

### 1. Read Index

Read `wiki/_index.md`. If it doesn't exist:
- Run `node scripts/save-digest.js init`
- Tell user: "Wiki is empty. Run /project:digest first to populate it."
- STOP

If the index shows 0 companies and 0 concepts:
- Tell user: "Wiki has no content yet. Run /project:digest to scrape and populate."
- STOP

### 2. Search for Relevant Pages

Use the TF-IDF search index for ranked results:
```bash
node scripts/search-index.js search "{question keywords}"
```

If `wiki/_search.json` doesn't exist, rebuild it first:
```bash
node scripts/search-index.js build
```

The search returns pages ranked by relevance score. Take the top 5-8 results.

### 3. Read Relevant Pages

Read the identified pages (up to 10). If a page fails to read, skip it and note the gap.

Also read `wiki/_index.md` for overview context.

### 4. Synthesize Answer

Compose a comprehensive answer:
- Cite specific sources with links
- Reference wiki pages using `[[backlinks]]`
- Note any gaps in wiki coverage
- Suggest follow-up questions
- Clearly mark what comes from the wiki vs your general knowledge

### 5. Mandatory Writeback

**Every substantive answer MUST be written back to the wiki.** This is the core principle — knowledge compounds only if it's persisted.

1. **Daily digest**: Append to `wiki/_daily/{date}.md` under a `## Q&A` section with the question and answer summary
2. **Concept/entity pages**: If the answer clarifies relationships or reveals new connections, update the relevant wiki pages
3. **New pages**: If the answer covers a topic that deserves its own page but none exists, create one
4. **Log**: Run `node scripts/save-digest.js log ask "{short question summary} → {n} pages cited"`

Only skip writeback if the question is trivially simple (e.g. "how many pages are there?").

### 6. Output

Print the answer directly. State which wiki pages were updated by the writeback.
