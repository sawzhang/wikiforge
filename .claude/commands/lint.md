# Lint the Wiki

Run health checks on the wiki and report issues.

## Pre-flight

If `wiki/_index.md` doesn't exist or wiki/ has no content:
- Report "Wiki is empty, nothing to lint."
- STOP

## Checks

### 1. Broken Backlinks

Grep all `[[...]]` references across wiki/ files:
```
Grep pattern: \[\[([^\]]+)\]\]  path: wiki/
```

For each reference, check if the target file exists under wiki/. Collect all broken links.

### 2. Missing Entity Pages

Read `config/sources.json`. For each account in x_accounts:
- Slugify the name
- Check if a page exists in `wiki/companies/` or `wiki/people/`
- List missing pages

### 3. Stale Pages

Glob all .md files in wiki/companies/, wiki/people/, wiki/concepts/, wiki/coffee/, wiki/investing/. For each:
- Grep for the last `### YYYY-MM-DD` header
- Parse the date. If older than 7 days from today: flag as stale
- If no dated header found: flag as "never updated"

### 4. Orphan Pages

For each page in wiki/companies/, wiki/concepts/, wiki/people/, wiki/coffee/, wiki/investing/:
- Grep across ALL other wiki/ files for a `[[backlink]]` pointing to this page
- If zero incoming references: flag as orphan

### 5. Index Consistency

Read `wiki/_index.md`. Then:
- Glob all actual .md files in wiki/companies/, wiki/people/, wiki/concepts/
- Check: every listed page exists AND every existing page is listed
- Report mismatches both ways

### 6. Contradiction Scan

Extract all factual claims and check for internal inconsistencies:
```bash
node scripts/check-contradictions.js all
```

Look for:
- **Same entity, conflicting numbers** across pages (e.g., funding amount differs between company page and daily digest)
- **Superseded facts** that weren't updated (e.g., old price/benchmark still stated as "current")
- **Stale claims** where the date context is >30 days old and the claim involves a "current" or "latest" qualifier

If `wiki/_contradictions.md` exists, read it and check if any logged contradictions are still unresolved.

### 7. Suggested New Pages

Grep all wiki/ content for terms from `config/sources.json` keywords that appear 3+ times but have no concept page.

## Output

```
Wiki Health Report - {date}
================================
Pages: {n} companies, {n} concepts, {n} people, {n} daily digests
Total words: ~{n}

Issues Found:
- {n} broken backlinks
- {n} missing entity pages  
- {n} stale pages (>7 days)
- {n} orphan pages
- {n} index inconsistencies
- {n} unresolved contradictions

{Details for each issue}

Suggestions:
- Create page: [[concept-name]] (mentioned {n} times)
- Update stale: [[company-name]] (last updated {date})

Auto-fixable: {n} issues
```

## Auto-fix (if user passes "fix" argument)

If $ARGUMENTS contains "fix":
1. Run `node scripts/save-digest.js rebuild-index` to fix index consistency
2. Create stub pages for missing entities (basic template with name and Twitter handle)
3. Remove broken backlinks from pages (Edit the files to remove dead [[links]])
4. Report what was fixed

## Log (mandatory)

After lint completes: `node scripts/save-digest.js log lint "{n} issues found, {n} fixed"`
