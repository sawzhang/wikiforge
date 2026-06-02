#!/usr/bin/env node

// MCP Server — exposes the knowledge base as tools any agent (Claude, etc.) can use.
// Wraps the same KnowledgeCore as the web/chat. Two transports:
//   node scripts/mcp-server.js            → stdio   (local Claude Code / Desktop)
//   node scripts/mcp-server.js --http 3200 → HTTP   (remote agents via tunnel)

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const core = require('./core.js');
const ingest = require('./ingest.js');

function buildServer() {
  const server = new McpServer({ name: 'knowledge-base', version: '1.0.0' });

  server.registerTool('search_knowledge', {
    title: 'Search knowledge base',
    description: 'Full-text search the personal knowledge base (AI / coffee&tea / investing wiki). Returns ranked page slugs + titles. Use get_page to read a result, or ask for a synthesized answer.',
    inputSchema: { query: z.string().describe('search query (Chinese or English)'), limit: z.number().optional().describe('max results, default 8') },
  }, async ({ query, limit }) => {
    const hits = core.search(query, limit || 8);
    return { content: [{ type: 'text', text: JSON.stringify(hits, null, 2) }] };
  });

  server.registerTool('get_page', {
    title: 'Get wiki page',
    description: 'Read the full markdown of one wiki page by slug, e.g. "coffee/product-report" or "companies/anthropic".',
    inputSchema: { slug: z.string().describe('page slug like type/name') },
  }, async ({ slug }) => {
    const md = core.getPage(slug);
    if (md == null) return { content: [{ type: 'text', text: `Page not found: ${slug}` }], isError: true };
    return { content: [{ type: 'text', text: md }] };
  });

  server.registerTool('ask', {
    title: 'Ask the knowledge base',
    description: 'Ask a natural-language question. Retrieves relevant wiki pages and synthesizes a cited answer using only the knowledge base (LLM + wiki, no hallucination). Returns answer + source slugs.',
    inputSchema: { question: z.string().describe('the question') },
  }, async ({ question }) => {
    const r = await core.ask(question, {});
    const cites = r.citations.length ? `\n\nSources: ${r.citations.join(', ')}` : '';
    return { content: [{ type: 'text', text: r.answer + cites }] };
  });

  server.registerTool('list_recent', {
    title: 'List recent daily digests',
    description: 'List the most recent daily digest pages (newest first).',
    inputSchema: { count: z.number().optional().describe('how many, default 7') },
  }, async ({ count }) => {
    return { content: [{ type: 'text', text: JSON.stringify(core.recent(count || 7), null, 2) }] };
  });

  server.registerTool('ingest', {
    title: 'Write back to knowledge base',
    description: 'Append or create a wiki page (cross-agent write-back). type e.g. concepts/companies/coffee/investing; mode "append" (default) or "create".',
    inputSchema: {
      type: z.string().describe('wiki type dir, e.g. concepts'),
      slug: z.string().describe('page slug, e.g. my-note'),
      content: z.string().describe('markdown content to write'),
      mode: z.enum(['append', 'create']).optional(),
    },
  }, async ({ type, slug, content, mode }) => {
    const fp = (mode === 'create') ? ingest.ingestWikiPage(type, slug, content) : ingest.appendToWikiPage(type, slug, content);
    return { content: [{ type: 'text', text: `OK → ${type}/${slug} (${mode || 'append'})` }] };
  });

  return server;
}

async function main() {
  const args = process.argv.slice(2);
  const httpIdx = args.indexOf('--http');

  if (httpIdx >= 0) {
    // HTTP (Streamable) transport for remote agents.
    const http = require('http');
    const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
    const port = parseInt(args[httpIdx + 1]) || 3200;
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined }); // stateless
    await server.connect(transport);
    http.createServer((req, res) => {
      if (req.url === '/mcp' || req.url === '/') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => transport.handleRequest(req, res, body ? safeParse(body) : undefined));
      } else { res.writeHead(404); res.end('not found'); }
    }).listen(port, () => console.error(`MCP HTTP server on http://localhost:${port}/mcp`));
  } else {
    // stdio transport for local Claude.
    const server = buildServer();
    await server.connect(new StdioServerTransport());
    console.error('MCP stdio server ready');
  }
}

function safeParse(s) { try { return JSON.parse(s); } catch { return undefined; } }

main().catch(e => { console.error('MCP server error:', e); process.exit(1); });
