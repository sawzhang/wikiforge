#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const {
  loadState, loadRawTweets, loadRawPapers,
  listWikiPages, slugify, readWikiPage,
  ROOT, WIKI_DIR
} = require('./save-digest.js');

const SOURCES = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'sources.json'), 'utf-8'));

// --- Entity registry: keyword → wiki page mapping ---

function buildEntityIndex() {
  const index = { companies: {}, people: {}, concepts: {}, coffee: {}, investing: {} };

  for (const [, accounts] of Object.entries(SOURCES.x_accounts)) {
    for (const acc of accounts) {
      const slug = slugify(acc.name);
      const wikiTypes = ['companies', 'people', 'coffee'];
      let type = null;
      for (const wt of wikiTypes) {
        if (fs.existsSync(path.join(WIKI_DIR, wt, `${slug}.md`))) { type = wt; break; }
      }
      if (!type) continue;

      const triggers = [
        acc.name.toLowerCase(),
        acc.handle.toLowerCase(),
        `@${acc.handle.toLowerCase()}`
      ];
      for (const t of triggers) {
        index[type][t] = slug;
      }
    }
  }

  for (const wikiType of ['concepts', 'coffee', 'investing']) {
    for (const page of listWikiPages(wikiType)) {
      const content = readWikiPage(wikiType, page.slug) || '';
      const title = content.split('\n').find(l => l.startsWith('# '))?.replace(/^#\s*/, '').toLowerCase() || page.slug;
      index[wikiType][title] = page.slug;
      index[wikiType][page.slug.replace(/-/g, ' ')] = page.slug;
    }
  }

  const keywordToConcept = {
    'ai agent': 'ai-agents', 'agentic': 'ai-agents', 'ai agents': 'ai-agents',
    'tool use': 'ai-agents', 'function calling': 'ai-agents', 'computer use': 'ai-agents',
    'mcp': 'ai-agents', 'model context protocol': 'ai-agents',
    'ai safety': 'ai-safety', 'alignment': 'ai-safety', 'red team': 'ai-safety',
    'safety': 'ai-safety', 'constitutional ai': 'ai-safety',
    'claude code': 'claude-code',
    'interpretability': 'interpretability', 'mechanistic interpretability': 'interpretability',
    'mixture of experts': 'mixture-of-experts', 'moe': 'mixture-of-experts',
    'open source ai': 'open-source-ai', 'open weight': 'open-source-ai', 'apache 2': 'open-source-ai',
    'rag': 'rag', 'retrieval augmented': 'rag', 'retrieval-augmented': 'rag',
    'speculative decoding': 'speculative-decoding',
    'rlhf': 'ai-safety', 'dpo': 'ai-safety', 'reward model': 'ai-safety',
    'fine-tuning': null, 'lora': null, 'qlora': null,
    'chain of thought': null, 'reasoning': null,
    'quantization': null, 'gguf': null,
    'multimodal': null, 'vision language': null,
    'world model': null, 'embodied ai': null,
    'vibe coding': null, 'ai coding': null
  };

  for (const [kw, slug] of Object.entries(keywordToConcept)) {
    if (slug) index.concepts[kw] = slug;
  }

  const keywordToCoffee = {
    'specialty coffee': 'specialty-coffee', 'third wave': 'specialty-coffee', 'single origin': 'specialty-coffee',
    'direct trade': 'specialty-coffee', 'sca': 'specialty-coffee',
    'starbucks': 'starbucks', 'sbux': 'starbucks',
    'luckin': 'luckin-coffee', '瑞幸': 'luckin-coffee',
    'manner': 'manner-coffee',
    'coffee tech': 'coffee-tech', 'smart cafe': 'coffee-tech', 'digital ordering': 'coffee-tech',
    'espresso': null, 'pour over': null, 'cold brew': null,
    'roast profile': null, 'cupping': null, 'q grader': null
  };

  for (const [kw, slug] of Object.entries(keywordToCoffee)) {
    if (slug) index.coffee[kw] = slug;
  }

  const keywordToInvesting = {
    'value investing': 'investment-philosophy', 'quantitative': 'investment-philosophy',
    'factor investing': 'investment-philosophy', 'portfolio': 'investment-philosophy',
    'a股': 'china-market', '美股': 'us-market', '港股': 'hk-market',
    'real estate': 'real-estate', '房产': 'real-estate', 'rental yield': 'real-estate'
  };

  for (const [kw, slug] of Object.entries(keywordToInvesting)) {
    if (slug) index.investing[kw] = slug;
  }

  return index;
}

// --- Match text against entity index ---

function matchEntities(text, entityIndex) {
  const lower = text.toLowerCase();
  const matches = { companies: new Set(), people: new Set(), concepts: new Set(), coffee: new Set(), investing: new Set() };

  for (const type of ['companies', 'people', 'concepts', 'coffee', 'investing']) {
    for (const [keyword, slug] of Object.entries(entityIndex[type])) {
      if (lower.includes(keyword)) {
        matches[type].add(slug);
      }
    }
  }

  return {
    companies: [...matches.companies],
    people: [...matches.people],
    concepts: [...matches.concepts],
    coffee: [...matches.coffee],
    investing: [...matches.investing]
  };
}

// --- Analyze raw tweets for a date ---

function analyzeTweets(date) {
  const raws = loadRawTweets(date);
  const entityIndex = buildEntityIndex();
  const results = [];

  for (const raw of raws) {
    if (!raw.tweets || raw.tweets.length === 0) continue;

    const allText = raw.tweets.map(t => t.text).join('\n');
    const matched = matchEntities(allText, entityIndex);

    const handleSlug = slugify(raw.screen_name || raw.file.replace('.json', ''));
    const isCompany = Object.values(entityIndex.companies).includes(handleSlug);
    const isPerson = Object.values(entityIndex.people).includes(handleSlug);
    if (isCompany && !matched.companies.includes(handleSlug)) matched.companies.push(handleSlug);
    if (isPerson && !matched.people.includes(handleSlug)) matched.people.push(handleSlug);

    results.push({
      file: raw.file,
      handle: raw.screen_name || raw.file,
      tweetCount: raw.tweets.length,
      matched,
      topTweets: raw.tweets
        .sort((a, b) => (b.likes || 0) - (a.likes || 0))
        .slice(0, 3)
        .map(t => ({ id: t.id, text: t.text?.substring(0, 150), likes: t.likes || 0 }))
    });
  }

  return results;
}

// --- Analyze raw papers for a date ---

function analyzePapers(date) {
  const raws = loadRawPapers(date);
  const entityIndex = buildEntityIndex();
  const results = [];

  for (const raw of raws) {
    const papers = raw.papers || [];
    for (const paper of papers) {
      const text = `${paper.title || ''} ${paper.abstract || ''}`;
      const matched = matchEntities(text, entityIndex);
      results.push({
        id: paper.id,
        title: paper.title,
        matched,
        hasAbstract: !!(paper.abstract),
        hasPdf: !!(paper.pdf)
      });
    }
  }

  return results;
}

// --- Suggest new pages ---

function suggestNewPages(date) {
  const state = loadState();
  const entityIndex = buildEntityIndex();
  const allSlugs = new Set([
    ...Object.values(entityIndex.companies),
    ...Object.values(entityIndex.people),
    ...Object.values(entityIndex.concepts)
  ]);

  const mentions = {};
  const raws = loadRawTweets(date);
  for (const raw of raws) {
    const tweets = Array.isArray(raw.tweets) ? raw.tweets : [];
    for (const tweet of tweets) {
      const words = tweet.text?.toLowerCase() || '';
      for (const kw of Object.keys(SOURCES.keywords || {}).flatMap(k => SOURCES.keywords[k])) {
        if (words.includes(kw.toLowerCase())) {
          mentions[kw] = (mentions[kw] || 0) + 1;
        }
      }
    }
  }

  const suggestions = [];
  for (const [kw, count] of Object.entries(mentions)) {
    if (count >= 2) {
      const slug = slugify(kw);
      if (!allSlugs.has(slug)) {
        suggestions.push({ keyword: kw, slug, mentions: count, type: 'concepts' });
      }
    }
  }

  return suggestions.sort((a, b) => b.mentions - a.mentions);
}

// --- Compile plan: what needs updating ---

function compilePlan(date) {
  const tweets = analyzeTweets(date);
  const papers = analyzePapers(date);
  const suggestions = suggestNewPages(date);

  const pagesToUpdate = {};

  for (const result of tweets) {
    for (const type of ['companies', 'people', 'concepts', 'coffee', 'investing']) {
      for (const slug of result.matched[type]) {
        const key = `${type}/${slug}`;
        if (!pagesToUpdate[key]) pagesToUpdate[key] = { type, slug, sources: [] };
        pagesToUpdate[key].sources.push({
          from: 'twitter',
          handle: result.handle,
          tweetCount: result.tweetCount,
          topTweets: result.topTweets
        });
      }
    }
  }

  for (const paper of papers) {
    for (const type of ['concepts', 'coffee', 'investing']) {
      for (const slug of paper.matched[type]) {
        const key = `${type}/${slug}`;
        if (!pagesToUpdate[key]) pagesToUpdate[key] = { type, slug, sources: [] };
        pagesToUpdate[key].sources.push({
          from: 'paper',
          id: paper.id,
          title: paper.title
        });
      }
    }
  }

  const mentionedHandles = extractMentionedHandles(date, 7);

  return {
    date,
    pagesToUpdate: Object.values(pagesToUpdate),
    newPapers: papers,
    suggestedNewPages: suggestions,
    mentionedHandles: mentionedHandles.slice(0, 15),
    stats: {
      tweetFiles: tweets.length,
      totalTweets: tweets.reduce((s, t) => s + t.tweetCount, 0),
      papers: papers.length,
      pagesAffected: Object.keys(pagesToUpdate).length,
      newPageSuggestions: suggestions.length,
      untrackedMentions: mentionedHandles.length
    }
  };
}

// --- Extract mentioned but untracked @handles from tweets ---
// Scans single date or aggregates across recent days

function extractMentionedHandles(date, daysBack = 0) {
  let allRaws = [];
  if (daysBack > 0) {
    const d = new Date(date);
    for (let i = 0; i <= daysBack; i++) {
      const day = new Date(d - i * 86400000).toISOString().slice(0, 10);
      allRaws = allRaws.concat(loadRawTweets(day));
    }
  } else {
    allRaws = loadRawTweets(date);
  }
  const raws = allRaws;
  const trackedHandles = new Set();

  // Build set of tracked handles
  for (const [, accounts] of Object.entries(SOURCES.x_accounts || {})) {
    for (const acc of accounts) {
      trackedHandles.add(acc.handle.toLowerCase());
    }
  }

  const mentions = {};
  const handleRegex = /@([a-zA-Z0-9_]{1,15})/g;

  for (const raw of raws) {
    const tweets = Array.isArray(raw.tweets) ? raw.tweets : [];
    for (const tweet of tweets) {
      const text = tweet.text || '';
      // Extract @mentions
      let match;
      while ((match = handleRegex.exec(text)) !== null) {
        const handle = match[1].toLowerCase();
        if (trackedHandles.has(handle)) continue;
        if (!mentions[handle]) mentions[handle] = { handle: match[1], count: 0, mentionedBy: new Set(), contexts: [] };
        mentions[handle].count++;
        mentions[handle].mentionedBy.add(raw.screen_name || raw.file);
        if (mentions[handle].contexts.length < 3) {
          mentions[handle].contexts.push(text.slice(0, 100));
        }
      }

      // Extract RT/quote sources — "RT @handle:" pattern
      const rtMatch = text.match(/RT @([a-zA-Z0-9_]{1,15}):/);
      if (rtMatch) {
        const handle = rtMatch[1].toLowerCase();
        if (!trackedHandles.has(handle)) {
          if (!mentions[handle]) mentions[handle] = { handle: rtMatch[1], count: 0, mentionedBy: new Set(), contexts: [] };
          mentions[handle].count += 2; // RT counts double
          mentions[handle].mentionedBy.add(raw.screen_name || raw.file);
        }
      }
    }
  }

  return Object.values(mentions)
    .map(m => ({ ...m, mentionedBy: [...m.mentionedBy] }))
    .filter(m => m.count >= 2)
    .sort((a, b) => b.count - a.count);
}

// --- CLI ---

if (require.main === module) {
  const action = process.argv[2];
  const date = process.argv[3] || new Date().toISOString().slice(0, 10);

  if (action === 'plan') {
    const plan = compilePlan(date);
    console.log(JSON.stringify(plan, null, 2));
  } else if (action === 'analyze-tweets') {
    console.log(JSON.stringify(analyzeTweets(date), null, 2));
  } else if (action === 'analyze-papers') {
    console.log(JSON.stringify(analyzePapers(date), null, 2));
  } else if (action === 'suggest') {
    console.log(JSON.stringify(suggestNewPages(date), null, 2));
  } else if (action === 'entity-index') {
    console.log(JSON.stringify(buildEntityIndex(), null, 2));
  } else if (action === 'mentions') {
    const mentions = extractMentionedHandles(date);
    console.log(JSON.stringify(mentions, null, 2));
  } else {
    console.log('Usage: compile.js [plan|analyze-tweets|analyze-papers|suggest|entity-index|mentions] [date]');
  }
}

module.exports = {
  buildEntityIndex, matchEntities,
  analyzeTweets, analyzePapers, extractMentionedHandles,
  suggestNewPages, compilePlan
};
