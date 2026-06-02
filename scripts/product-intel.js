#!/usr/bin/env node

// Product Intelligence: new product discovery + review collection + scoring.
// Auto-discovers new products from coffee/tea brands on Xiaohongshu,
// collects user reviews + comments, and generates product scores.
//
// Usage:
//   node scripts/product-intel.js discover                    # discover new products from all brands
//   node scripts/product-intel.js discover starbucks          # discover from one brand
//   node scripts/product-intel.js collect <product-slug>      # collect reviews for a known product
//   node scripts/product-intel.js score <product-slug>        # score a product from collected data
//   node scripts/product-intel.js report                      # generate weekly product report
//   node scripts/product-intel.js list                        # list tracked products
//
// Requires: xiaohongshu-mcp running at localhost:18060

const fs = require('fs');
const path = require('path');
const http = require('http');
const { atomicWrite, slugify, today, appendToLog, safeJsonParse, writeWikiPage, readWikiPage } = require('./save-digest.js');

const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'raw');
const PRODUCTS_FILE = path.join(ROOT, 'state-products.json');
const XHS_BASE = 'http://localhost:18060/api/v1';
// Anti-block throttle (shared config with fetch-xiaohongshu.js).
const ANTI = (safeJsonParse(fs.readFileSync(path.join(ROOT, 'config', 'config.json'), 'utf-8'), {}).antiDetection || {}).xiaohongshu || {};
const DELAY_MIN = (ANTI.minDelaySeconds || 20) * 1000;
const DELAY_MAX = (ANTI.maxDelaySeconds || 45) * 1000;
const MAX_BRANDS = ANTI.maxBrandsPerCycle || 2;

const BRANDS = {
  starbucks: { name: '星巴克', keywords: ['星巴克新品', '星巴克测评'], slug: 'starbucks' },
  luckin: { name: '瑞幸', keywords: ['瑞幸新品', '瑞幸测评'], slug: 'luckin' },
  heytea: { name: '喜茶', keywords: ['喜茶新品', '喜茶测评'], slug: 'heytea' },
  nayuki: { name: '奈雪', keywords: ['奈雪新品', '奈雪测评'], slug: 'nayuki' },
  chagee: { name: '霸王茶姬', keywords: ['霸王茶姬新品', '霸王茶姬测评'], slug: 'chagee' },
  manner: { name: 'Manner', keywords: ['Manner新品', 'Manner咖啡'], slug: 'manner' },
  mixue: { name: '蜜雪冰城', keywords: ['蜜雪冰城新品'], slug: 'mixue' }
};

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function randomDelay() { return DELAY_MIN + Math.floor(Math.random() * (DELAY_MAX - DELAY_MIN)); }
function productSlug(brandKey, name) {
  // Use brand key + hash for reliable slugs with Chinese names
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
  return `${brandKey}-${Math.abs(hash).toString(36)}`;
}

function loadProducts() {
  if (fs.existsSync(PRODUCTS_FILE)) return safeJsonParse(fs.readFileSync(PRODUCTS_FILE, 'utf-8'), { products: {}, lastDiscover: null });
  return { products: {}, lastDiscover: null };
}

function saveProducts(data) {
  data.lastDiscover = new Date().toISOString();
  atomicWrite(PRODUCTS_FILE, JSON.stringify(data, null, 2));
}

function xhsApi(endpoint, body) {
  return new Promise((resolve, reject) => {
    const jsonBody = JSON.stringify(body);
    const url = new URL(`${XHS_BASE}${endpoint}`);
    const req = http.request({
      hostname: url.hostname, port: url.port, path: url.pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonBody) },
      timeout: 120000
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        const parsed = safeJsonParse(data, null);
        resolve(parsed);
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.write(jsonBody);
    req.end();
  });
}

async function searchXHS(keyword) {
  let result;
  try {
    result = await xhsApi('/feeds/search', { keyword, filters: { sort_by: '最新', note_type: '图文' } });
  } catch { return []; }
  if (!result?.success) return [];
  return (result.data?.feeds || []).map(f => {
    const card = f.noteCard || {};
    const interact = card.interactInfo || {};
    return {
      id: f.id,
      xsecToken: f.xsecToken,
      title: card.displayTitle || card.title || '',
      user: card.user?.nickname || '',
      userId: card.user?.userId || '',
      likes: parseInt(interact.likedCount) || 0,
      collected: parseInt(interact.collectedCount) || 0,
      comments: parseInt(interact.commentCount) || 0,
      type: card.type === 'video' ? 'video' : 'image'
    };
  });
}

async function getFeedDetail(feedId, xsecToken, loadComments = true) {
  const result = await xhsApi('/feeds/detail', {
    feed_id: feedId,
    xsec_token: xsecToken,
    load_all_comments: loadComments,
    comment_config: { limit: 20, click_more_replies: false, max_replies_threshold: 5, scroll_speed: 'normal' }
  });
  if (!result?.success) return null;

  // API returns { data: { feed_id, data: { note: {...}, comments: {...} } } }
  const inner = result.data?.data || result.data || {};
  const detail = inner.note || inner.feedDetail || {};
  const commentList = inner.comments || inner.commentList || {};
  const comments = (commentList.list || []).map(c => ({
    content: c.content || '',
    likes: parseInt(c.likeCount) || 0,
    user: c.userInfo?.nickname || '',
    time: c.createTime || '',
    subComments: (c.subComments || []).map(s => ({
      content: s.content || '',
      likes: parseInt(s.likeCount) || 0,
      user: s.userInfo?.nickname || ''
    }))
  }));

  const interact = detail.interactInfo || {};
  return {
    noteId: detail.noteId || feedId,
    title: detail.title || '',
    desc: detail.desc || '',
    time: detail.time || '',
    likes: parseInt(interact.likedCount) || 0,
    collected: parseInt(interact.collectedCount) || 0,
    shared: parseInt(interact.sharedCount) || 0,
    commentCount: parseInt(interact.commentCount) || 0,
    comments
  };
}

// Extract product names from post titles using pattern matching
function extractProductNames(posts, brandName) {
  const products = {};
  // Product name suffixes (drink types)
  const suffixes = '拿铁|美式|冰茶|奶茶|果茶|冰|奶昔|特调|PRO|pro|GO|go|星冰乐|冷萃|气泡|轻乳茶|多肉|芝芝|生椰|厚乳|鲜萃|摇摇|冰沙|柠檬茶|奶盖';
  const noiseWords = /测评|新品|推荐|分享|合集|打卡|探店|攻略|避雷|踩雷|必喝|回购|vlog|Vlog|VLOG|日常|真的是|怎么就|放不下|次喝|么就|只有个|周只有|欢迎/;

  for (const post of posts) {
    const title = post.title;
    const patterns = [
      // "品牌 + 产品名（含饮品后缀）"
      new RegExp(`${brandName}[的]?[\\s]?(.{1,12}(?:${suffixes}))`, 'g'),
      // 带书名号/引号的产品名
      /[「《【""](.{2,15}(?:拿铁|美式|冰茶|奶茶|果茶|特调|冷萃|气泡|轻乳茶|多肉|芝芝|生椰))[」》】""]/g,
      // "联名" pattern: "X联名XXX"
      /联名[：:]?\s*(.{2,15})/g,
      // 明确的产品名格式: 中文名+英文/数字
      new RegExp(`((?:[\\u4e00-\\u9fa5]{2,6})(?:${suffixes}))`, 'g'),
    ];
    for (const pattern of patterns) {
      let match;
      while ((match = pattern.exec(title)) !== null) {
        let name = match[1].trim().replace(/^[，。！？\s]+|[，。！？\s]+$/g, '');
        if (name.length < 2 || name.length > 20) continue;
        if (noiseWords.test(name)) continue;
        // Normalize
        const key = name.replace(/\s+/g, '');
        if (!products[key]) products[key] = { name, mentions: 0, posts: [] };
        products[key].mentions++;
        products[key].posts.push({ id: post.id, xsecToken: post.xsecToken, title: post.title, likes: post.likes, comments: post.comments, collected: post.collected });
      }
    }
  }
  return Object.values(products).sort((a, b) => b.mentions - a.mentions);
}

// Score a product based on collected reviews
function scoreProduct(reviews) {
  if (!reviews || reviews.length === 0) return null;

  const positiveWords = /好喝|推荐|回购|绝了|太好了|惊艳|必喝|真香|神仙|完美|超赞|好评|爱了|入坑|上头|yyds|YYDS|无限回购|喝不腻|太可以|绝绝子|天花板|封神|心头好|宝藏|救命好喝|每日一杯|闭眼入|强推|安利|满分|五星|好好喝|太香了|恋爱的味道|奶味十足|清爽|顺滑|浓郁|刚好|适口|层次丰富/;
  const negativeWords = /难喝|踩雷|不推荐|失望|一般般|太甜了|太腻了|不行|拉胯|翻车|避雷|踩坑|差评|退款|不好喝|踩大雷|又贵又难喝|智商税|不值|割韭菜|再也不买|劝退|别买|药味|怪味|苦涩|腥味|齁甜|假滑|寡淡|没味道|塑料味|不如|性价比低|涨价|缩水/;

  let totalLikes = 0, totalCollected = 0, totalComments = 0;
  let positiveCount = 0, negativeCount = 0, neutralCount = 0;
  let commentSentiments = [];

  for (const review of reviews) {
    totalLikes += review.likes || 0;
    totalCollected += review.collected || 0;
    totalComments += review.commentCount || 0;

    // Title + desc sentiment
    const text = `${review.title} ${review.desc || ''}`;
    if (positiveWords.test(text)) positiveCount++;
    else if (negativeWords.test(text)) negativeCount++;
    else neutralCount++;

    // Comment sentiments
    for (const c of review.comments || []) {
      if (positiveWords.test(c.content)) commentSentiments.push(1);
      else if (negativeWords.test(c.content)) commentSentiments.push(-1);
      else commentSentiments.push(0);
    }
  }

  const totalReviews = reviews.length;
  const positiveRate = totalReviews > 0 ? positiveCount / totalReviews : 0;
  const negativeRate = totalReviews > 0 ? negativeCount / totalReviews : 0;
  const avgLikes = totalReviews > 0 ? Math.round(totalLikes / totalReviews) : 0;
  const avgComments = totalReviews > 0 ? Math.round(totalComments / totalReviews) : 0;

  const commentPositiveRate = commentSentiments.length > 0
    ? commentSentiments.filter(s => s > 0).length / commentSentiments.length : 0;

  // Composite score (0-10)
  const sentimentScore = (positiveRate * 10 - negativeRate * 5 + 5); // base 5, range 0-10
  const engagementScore = Math.min(10, Math.log10(avgLikes + 1) * 3); // log scale
  const commentScore = commentPositiveRate * 10;

  const overall = Math.round(((sentimentScore * 0.4 + engagementScore * 0.3 + commentScore * 0.3) + Number.EPSILON) * 10) / 10;

  return {
    overall: Math.max(0, Math.min(10, overall)),
    sentiment: { positive: positiveCount, negative: negativeCount, neutral: neutralCount, positiveRate: Math.round(positiveRate * 100) },
    engagement: { avgLikes, avgComments, totalCollected },
    comments: { total: commentSentiments.length, positiveRate: Math.round(commentPositiveRate * 100) },
    reviewCount: totalReviews
  };
}

async function discoverBrand(brandKey) {
  const brand = BRANDS[brandKey];
  if (!brand) { console.error(`Unknown brand: ${brandKey}`); return null; }

  console.error(`\n  Discovering ${brand.name} products...`);
  let allPosts = [];

  for (const keyword of brand.keywords) {
    console.error(`    Searching: ${keyword}`);
    const posts = await searchXHS(keyword);
    if (posts.length > 0) {
      console.error(`      ✓ ${posts.length} posts`);
      allPosts = allPosts.concat(posts);
    } else {
      console.error(`      ✗ no results or timeout`);
    }
    await sleep(randomDelay());
  }

  const products = extractProductNames(allPosts, brand.name);
  console.error(`    Found ${products.length} product candidates`);

  return { brand: brand.name, brandKey, posts: allPosts.length, products };
}

async function collectProductReviews(productName, brandName, maxPosts = 15, fast = false) {
  console.error(`\n  Collecting reviews for "${productName}" (${brandName})...`);

  // Search with multiple keyword variations for broader coverage.
  // Fast mode (daemon) uses a single search — XHS search is ~30s each via Chrome.
  const keywords = fast
    ? [`${brandName}${productName}`]
    : [`${brandName}${productName}`, `${productName}测评`, `${productName}好喝`];
  let allPosts = [];
  const seenIds = new Set();

  for (const keyword of keywords) {
    console.error(`    Search: ${keyword}`);
    const posts = await searchXHS(keyword);
    for (const p of posts) {
      if (!seenIds.has(p.id)) { seenIds.add(p.id); allPosts.push(p); }
    }
    console.error(`      ✓ ${posts.length} posts (${allPosts.length} total unique)`);
    await sleep(randomDelay());
  }

  if (allPosts.length === 0) return [];

  // Sort by engagement (likes + comments + collected) to get most informative posts
  allPosts.sort((a, b) => (b.likes + b.comments + b.collected) - (a.likes + a.comments + a.collected));
  const toCollect = allPosts.slice(0, maxPosts);

  // Primary data: search result metadata (always available)
  const reviews = toCollect.map(p => ({
    id: p.id,
    title: p.title,
    desc: '',
    likes: p.likes,
    collected: p.collected,
    commentCount: p.comments,
    shared: 0,
    comments: [],
    user: p.user,
    _source: 'search'
  }));

  // Fast mode (daemon): skip the per-post detail/comment fetch entirely — each
  // getFeedDetail with full comments costs ~2min of Chrome scrolling. Search
  // metadata (titles + engagement) is enough for scoreProduct.
  if (fast) return reviews;

  // Enhancement: try to get detail + comments for top 5 posts
  const topN = Math.min(5, toCollect.length);
  for (let i = 0; i < topN; i++) {
    const post = toCollect[i];
    console.error(`    Detail: ${post.title.slice(0, 40)}...`);
    let detail;
    try { detail = await getFeedDetail(post.id, post.xsecToken, true); } catch { detail = null; }
    if (detail && (detail.title || detail.desc || detail.comments.length > 0)) {
      // Merge detail data into review
      reviews[i].desc = detail.desc || reviews[i].desc;
      reviews[i].title = detail.title || reviews[i].title;
      reviews[i].likes = detail.likes || reviews[i].likes;
      reviews[i].collected = detail.collected || reviews[i].collected;
      reviews[i].shared = detail.shared || 0;
      reviews[i].commentCount = detail.commentCount || reviews[i].commentCount;
      reviews[i].comments = detail.comments || [];
      reviews[i]._source = 'detail';
      console.error(`      ✓ ${detail.comments.length} comments, desc: ${detail.desc ? detail.desc.slice(0, 30) + '...' : 'none'}`);
    } else {
      console.error(`      ⚠ detail empty, using search metadata`);
    }
    await sleep(randomDelay());
  }

  return reviews;
}

function generateProductWikiPage(brandKey, product, score, reviews) {
  const brand = BRANDS[brandKey];
  let page = `# ${brand.name} — ${product.name}\n\n`;
  page += `> Auto-discovered from Xiaohongshu on ${product.discoveredAt || today()}. Last scored: ${today()}\n\n`;

  if (score) {
    const stars = score.overall >= 8 ? '🔥' : score.overall >= 6 ? '👍' : score.overall >= 4 ? '😐' : '👎';
    page += `## Score: ${score.overall}/10 ${stars}\n\n`;
    page += `| Metric | Value |\n|---|---|\n`;
    page += `| Overall | **${score.overall}/10** |\n`;
    page += `| Post Sentiment | ${score.sentiment.positiveRate}% positive (${score.sentiment.positive}+ ${score.sentiment.negative}- ${score.sentiment.neutral}neutral) |\n`;
    page += `| Engagement | avg ${score.engagement.avgLikes} likes, ${score.engagement.avgComments} comments |\n`;
    page += `| Comment Sentiment | ${score.comments.positiveRate}% positive (${score.comments.total} analyzed) |\n`;
    page += `| Reviews Analyzed | ${score.reviewCount} |\n\n`;
  }

  // Top reviews sorted by engagement
  const sortedReviews = (reviews || []).sort((a, b) => (b.likes + b.comments) - (a.likes + a.comments));
  page += `## Top Reviews\n\n`;
  for (const r of sortedReviews.slice(0, 8)) {
    const engagement = [r.likes && `${r.likes}❤️`, r.collected && `${r.collected}⭐`, r.commentCount && `${r.commentCount}💬`].filter(Boolean).join(' ');
    page += `- **${r.title || 'Untitled'}** by ${r.user || '?'} — ${engagement || 'no engagement data'}\n`;
    if (r.desc) page += `  > ${r.desc.slice(0, 150).replace(/\n/g, ' ')}\n`;
    if (r.comments?.length > 0) {
      for (const c of r.comments.slice(0, 2)) {
        page += `  - 💬 "${c.content.slice(0, 80)}" (${c.likes}❤️)\n`;
      }
    }
  }

  page += `\n## Related\n- [[coffee/${brandKey === 'starbucks' ? 'starbucks-digital' : brandKey + '-analysis'}]]\n- [[coffee/coffee-ai-intersection]]\n- [[coffee/product-report]]\n`;
  return page;
}

// CLI
(async () => {
  const action = process.argv[2];

  if (action === 'list') {
    const data = loadProducts();
    console.log(`Tracked products (last discover: ${data.lastDiscover || 'never'}):`);
    for (const [slug, prod] of Object.entries(data.products)) {
      console.log(`  - ${prod.brand} ${prod.name} (${prod.mentions} mentions, score: ${prod.score?.overall || '?'})`);
    }
    return;
  }

  if (action === 'discover') {
    const brandFilter = process.argv[3];
    const data = loadProducts();
    // Anti-block: cap brands per cycle and rotate through them (persisted offset),
    // so we don't search all 7 brands' keywords in one burst.
    let brands;
    if (brandFilter) {
      brands = [brandFilter];
    } else {
      const all = Object.keys(BRANDS);
      const off = data.brandOffset || 0;
      brands = all.length <= MAX_BRANDS ? all : Array.from({ length: MAX_BRANDS }, (_, i) => all[(off + i) % all.length]);
      data.brandOffset = (off + MAX_BRANDS) % all.length;
      console.error(`  brands this cycle: ${brands.join(', ')} (${brands.length}/${all.length}), delay ${DELAY_MIN / 1000}-${DELAY_MAX / 1000}s`);
    }
    const allDiscovered = [];

    for (const brandKey of brands) {
      const result = await discoverBrand(brandKey);
      if (!result) continue;
      for (const prod of result.products) {
        const slug = productSlug(result.brandKey, prod.name);
        if (!data.products[slug]) {
          data.products[slug] = {
            brand: result.brand, brandKey: result.brandKey,
            name: prod.name, slug, mentions: prod.mentions,
            discoveredAt: today(), posts: prod.posts.slice(0, 5),
            score: null, reviews: []
          };
          allDiscovered.push({ brand: result.brand, name: prod.name, mentions: prod.mentions });
        } else {
          data.products[slug].mentions = Math.max(data.products[slug].mentions, prod.mentions);
        }
      }
    }

    saveProducts(data);
    appendToLog('product-discover', `${allDiscovered.length} new products across ${brands.length} brands`);
    console.log(JSON.stringify({ status: 'ok', newProducts: allDiscovered, totalTracked: Object.keys(data.products).length }));
    return;
  }

  if (action === 'collect') {
    const slug = process.argv[3];
    const data = loadProducts();
    const prod = data.products[slug];
    if (!prod) { console.error(`Product "${slug}" not found. Run "discover" first or use "list".`); process.exit(1); }

    const reviews = await collectProductReviews(prod.name, prod.brand, 8);
    prod.reviews = reviews;
    prod.lastCollected = today();

    const score = scoreProduct(reviews);
    prod.score = score;

    saveProducts(data);

    // Write wiki page
    const page = generateProductWikiPage(prod.brandKey, prod, score, reviews);
    const wikiSlug = `product-${slug}`;
    writeWikiPage('coffee', wikiSlug, page);

    appendToLog('product-collect', `${prod.brand} ${prod.name}: ${reviews.length} reviews, score ${score?.overall || '?'}/10`);
    console.log(JSON.stringify({ status: 'ok', product: prod.name, reviews: reviews.length, score }));
    return;
  }

  if (action === 'score') {
    const slug = process.argv[3];
    const data = loadProducts();
    const prod = data.products[slug];
    if (!prod?.reviews?.length) { console.error(`No reviews for "${slug}". Run "collect" first.`); process.exit(1); }
    const score = scoreProduct(prod.reviews);
    prod.score = score;
    saveProducts(data);
    console.log(JSON.stringify({ status: 'ok', product: prod.name, score }));
    return;
  }

  if (action === 'enrich') {
    // Auto-collect + score + write wiki page for the top-K unscored real products.
    // This is what turns discovered candidates into pages visible on the web UI.
    const K = parseInt(process.argv[3], 10) || 2;
    const SUFFIX = /(?:拿铁|美式|冰茶|奶茶|果茶|特调|冷萃|气泡|轻乳茶|多肉|芝芝|生椰|厚乳|鲜萃|奶昔|星冰乐|柠檬茶|奶盖|奶绿|冰乐|椰云)$/;
    const NOISE = /(的|吗|呢|吧|了|到底|叫不叫|欢迎|建议|是用|有人|难得|两款|终于|浅尝|好听|杯的|又全冰|正式|同款|和海盐|怎么|不如|这般|放不下|次喝)/;
    const data = loadProducts();
    const targets = Object.values(data.products)
      .filter(p => !p.score)
      .filter(p => { const n = (p.name || '').replace(/\s+/g, ''); return n.length >= 3 && n.length <= 10 && SUFFIX.test(n) && !NOISE.test(n); })
      .sort((a, b) => b.mentions - a.mentions)
      .slice(0, K);

    const done = [];
    for (const prod of targets) {
      try {
        const reviews = await collectProductReviews(prod.name, prod.brand, 8, true);
        prod.reviews = reviews;
        prod.lastCollected = today();
        prod.score = scoreProduct(reviews);
        saveProducts(data);
        writeWikiPage('coffee', `product-${prod.slug}`, generateProductWikiPage(prod.brandKey, prod, prod.score, reviews));
        done.push({ name: prod.name, reviews: reviews.length, score: prod.score?.overall || null });
      } catch (e) {
        console.error(`  enrich ${prod.name} failed: ${e.message}`);
      }
    }
    appendToLog('product-enrich', `${done.length} products collected+scored+paged`);
    console.log(JSON.stringify({ status: 'ok', enriched: done }));
    return;
  }

  if (action === 'promote') {
    // Auto-promote high-confidence new products into a MACHINE-MANAGED keyword list
    // (sources.json → xiaohongshu.auto_keywords), separate from the hand-curated
    // search_keywords. Strict denoise filter doubles as the admission gate.
    const MIN_MENTIONS = 3;
    const CAP = 15;            // keep only the freshest N auto keywords
    const RECENT_DAYS = 14;
    const SUFFIX = /(?:拿铁|美式|冰茶|奶茶|果茶|特调|冷萃|气泡|轻乳茶|多肉|芝芝|生椰|厚乳|鲜萃|奶昔|星冰乐|柠檬茶|奶盖|奶绿|冰乐|椰云)$/;
    const NOISE = /(的|吗|呢|吧|了|到底|叫不叫|欢迎|建议|是用|有人|难得|两款|终于|浅尝|好听|杯的|又全冰|正式|同款|和海盐|怎么|不如|这般|放不下|次喝)/;
    const qualifies = (name) => {
      const n = (name || '').replace(/\s+/g, '');
      return n.length >= 3 && n.length <= 10 && SUFFIX.test(n) && !NOISE.test(n);
    };

    const data = loadProducts();
    const stamp = today();
    const recentCut = Date.now() - RECENT_DAYS * 86400000;
    const candidates = Object.values(data.products)
      .filter(p => p.mentions >= MIN_MENTIONS && qualifies(p.name))
      .filter(p => !p.discoveredAt || new Date(p.discoveredAt).getTime() > recentCut)
      .sort((a, b) => b.mentions - a.mentions);

    const sourcesPath = path.join(ROOT, 'config', 'sources.json');
    const sources = JSON.parse(fs.readFileSync(sourcesPath, 'utf-8'));
    sources.xiaohongshu = sources.xiaohongshu || {};
    const manual = new Set(sources.xiaohongshu.search_keywords || []);
    let auto = sources.xiaohongshu.auto_keywords || [];
    const have = new Set(auto.map(a => a.keyword));

    const added = [];
    for (const p of candidates) {
      const kw = p.name.replace(/\s+/g, '');
      if (manual.has(kw) || have.has(kw)) continue;
      auto.push({ keyword: kw, brand: p.brand, mentions: p.mentions, addedAt: stamp });
      have.add(kw);
      added.push(kw);
    }
    // prune to freshest CAP by addedAt (keep newest)
    auto.sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));
    const pruned = auto.slice(CAP).map(a => a.keyword);
    auto = auto.slice(0, CAP);
    sources.xiaohongshu.auto_keywords = auto;
    atomicWrite(sourcesPath, JSON.stringify(sources, null, 2));

    appendToLog('product-promote', `+${added.length} auto keywords${pruned.length ? `, -${pruned.length} pruned` : ''} (${auto.length} active)`);
    console.log(JSON.stringify({ status: 'ok', added, pruned, activeAutoKeywords: auto.length }));
    return;
  }

  if (action === 'report') {
    const data = loadProducts();
    const scored = Object.values(data.products).filter(p => p.score).sort((a, b) => (b.score?.overall || 0) - (a.score?.overall || 0));

    let report = `# Product Intelligence Report — ${today()}\n\n`;
    report += `## Rankings\n\n| Rank | Brand | Product | Score | Positive% | Avg Likes | Reviews |\n|---|---|---|---|---|---|---|\n`;
    scored.forEach((p, i) => {
      report += `| ${i + 1} | ${p.brand} | ${p.name} | **${p.score.overall}** | ${p.score.sentiment.positiveRate}% | ${p.score.engagement.avgLikes} | ${p.score.reviewCount} |\n`;
    });

    report += `\n## Unscored (need collection)\n\n`;
    Object.values(data.products).filter(p => !p.score).forEach(p => {
      report += `- ${p.brand} ${p.name} (${p.mentions} mentions, discovered ${p.discoveredAt})\n`;
    });

    writeWikiPage('coffee', 'product-report', report);
    appendToLog('product-report', `${scored.length} scored, ${Object.keys(data.products).length} total tracked`);
    console.log(JSON.stringify({ status: 'ok', scored: scored.length, total: Object.keys(data.products).length }));
    return;
  }

  console.log(`Usage: product-intel.js <action>

Actions:
  discover [brand]     Discover new products from XHS (brands: ${Object.keys(BRANDS).join(', ')})
  collect <slug>       Collect detailed reviews + comments for a product
  score <slug>         Re-score from existing reviews
  report               Generate product ranking wiki page
  list                 List all tracked products`);
})();
