# 知识平台化路线 (Knowledge Platform)

把"个人知识库"升级为对外提供服务的知识平台:同一份 `wiki/` 知识,通过统一服务层 `KnowledgeCore`，向 人 / Agent / 程序 三类消费者开放。

## 决策(已定)
- **Chatbot**: LLM + wiki 方案(Karpathy 模式),短期不做 RAG/向量。检索用现有 TF-IDF `_search.json` 选页 → 喂 MiniMax 流式回答。
- **设计**: Claude 暖色编辑风(cream #faf9f5 / clay #d97757 / 衬线标题)。
- **鉴权**: 人走密码/session；外部 agent 走 API key。
- **LLM**: MiniMax-M3,Anthropic 兼容 `https://api.minimaxi.com/anthropic/v1/messages`,**直连不用代理**,推理模型(content 里 thinking + text 块)。

## 架构
```
wiki/*.md + _search.json ──▶ KnowledgeCore (scripts/core.js)
                              search() getPage() ask(stream) ingest() recent()
                                   │         │          │
                              ┌────▼───┐ ┌───▼───┐ ┌────▼────┐
                              │ Web+Chat│ │  MCP  │ │ REST/SSE│
                              │server.js│ │ +A2A  │ │  API    │
                              └─────────┘ └───────┘ └─────────┘
```
原则:所有出口复用同一个 core,不重复实现检索/生成。

## 分期
- **P0 KnowledgeCore** (`scripts/core.js`) — search / getPage / readIndex / ask(流式) / recent。✅ 进行中
- **P1 Chatbot API** — `/api/chat` SSE 流式,LLM+wiki,带 `[[引用]]`。
- **P2 Web 重设计** — `scripts/server.js`,Claude 暖色风三栏 + Ask 面板,响应式,取代 serve.js。
- **P3 MCP Server** — `@modelcontextprotocol/sdk`,工具 search_knowledge/get_page/ask/ingest/recent,stdio + HTTP。
- **P4 鉴权 + A2A** — 人 session、agent API key、rate limit;`/.well-known/agent.json` + A2A task 端点(委托 ask)。

## 关键技术点
- MiniMax 流式:POST `/v1/messages` `stream:true`,SSE `content_block_delta` 且 `delta.type==='text_delta'` 才是正文(`thinking_delta` 是推理过程,丢弃)。
- 检索:`_search.json`(TF-IDF + CJK bigram),`core.search()` 选 top-K 页喂上下文。
- 鉴权落地后,公网入口(cloudflared)才面向外部 agent 开放。
