# Compile Wiki

Compile raw data into wiki without scraping. Use when you've manually added data to raw/ or want to reprocess existing data.

## Pre-flight

```bash
node scripts/save-digest.js validate
```

## Step 1: Generate Compile Plan

```bash
node scripts/compile.js plan [date]
```

This outputs:
- **pagesToUpdate**: which wiki pages need updating, with source tweets/papers mapped to each
- **newPapers**: papers matched to concept pages
- **suggestedNewPages**: keywords appearing 2+ times that lack concept pages
- **stats**: summary counts

Use this plan to guide all subsequent steps. Do NOT manually guess which pages to update.

## Step 1.5: Extract Existing Claims (Contradiction Detection)

Before updating pages, extract factual claims from pages that will be modified:

```bash
node scripts/check-contradictions.js extract {type}/{slug}
```

For each page in `pagesToUpdate`, read its existing claims (numbers, prices, dates, comparisons). Keep these in mind while processing new data.

## Step 2: Process Each Page from the Plan

For each entry in `pagesToUpdate`:

1. Check if `wiki/{type}/{slug}.md` exists
2. If yes: Read it, then Edit to append new data under a dated `### YYYY-MM-DD` section
3. If no: Write a new page following the format of existing pages in that type directory
4. Use the `sources` array to know what content to add (tweet summaries, paper references)
5. Add `[[backlinks]]` using the matched entities from the plan
6. **Contradiction check**: Compare new data against extracted claims. If a new fact contradicts an existing claim (e.g., price changed, company reversed a decision, benchmark result superseded):
   - Log it: `node scripts/check-contradictions.js log "{type}/{slug}" "{old claim}" "{new data}" "{resolution}"`
   - Resolution can be: "updated" (old claim corrected), "superseded" (new data is more recent), "conflicting" (both may be valid, needs investigation)
   - Add a note in the page: `> ⚠️ Updated: [old claim] → [new data] (YYYY-MM-DD)`

## Step 3: Create Suggested Pages

For entries in `suggestedNewPages` with 3+ mentions:
- Create `wiki/concepts/{slug}.md` with a definition and recent activity from the raw data

## Step 4: Update Daily Digest

Create or update `wiki/_daily/{date}.md`:
- Aggregate new information organized by topic
- Add `[[backlinks]]` to entity pages
- If the file already has today's content, append under a new section

## Step 5: Rebuild Index

```bash
node scripts/save-digest.js rebuild-index
node scripts/search-index.js build
```

## Step 5.5: Review Untracked Mentions

The compile plan includes `mentionedHandles` — accounts mentioned by our tracked sources but not in our list.

If any handle has **3+ mentions from 2+ different tracked accounts**, flag it:

```
⚠️ Suggested account: @handle (Nx, mentioned by: account1, account2, ...)
```

This surfaces accounts that our tracked network considers important but we haven't added yet. The user can decide whether to add them to `config/sources.json`.

## Step 6: Log + Journal

**Mandatory** — every compile session must leave traces:

1. **Log entry**: `node scripts/save-digest.js log compile "{n} pages updated, {n} new pages, {n} papers processed"`
2. **Journal entry**: `node scripts/save-digest.js journal "{narrative of what was compiled, key findings, any surprises or contradictions noticed}"`
3. **Learnings** (if applicable): `node scripts/save-digest.js learning "{any reusable insight discovered during compile}"`

## Step 7: Report

```
Compiled: {n} pages updated, {n} new pages created
Plan: {n} tweet files, {n} papers, {n} suggestions
Wiki: {n} company, {n} concept, {n} people, {n} coffee, {n} investing pages
Index updated: wiki/_index.md
Log/journal updated.
```
