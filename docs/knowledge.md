# Knowledge (RAG): own collections, external sources and the assistant

Every client has a knowledge base its agents search with the `knowledge_search` tool. It has
three parts:

| Part | What | Where it lives |
|---|---|---|
| **Collections** | named bases you fill with text, pages and files ("produtos", "faq", "politicas") | Postgres + pgvector |
| **Connectors** | external indexes the client already has (Vertex AI Search, Azure AI Search, Bedrock, Elasticsearch, Pinecone, OpenAI vector stores, any HTTP retriever) | the provider; AgentPress only queries them |
| **Assistant** | a chat in Studio → Conhecimento that builds all of the above with the operator | — |

Each agent picks its **sources** (Studio → Agentes → Fontes de conhecimento, or
`agents[].sources` in a blueprint). `knowledge_search` searches those sources in parallel and
fuses the results with reciprocal rank fusion, so no source's score scale has to be comparable
with another's. A connector that fails or takes more than 8 s is reported next to the other
sources' hits; it never fails the customer's turn.

## Storage: Postgres + pgvector

- `DATABASE_URL` (or `POSTGRES_URL`, as Vercel / Neon set it) is required. Tables are created
  on first use: `press_kb_collections`, `press_kb_docs`, `press_kb_chunks`.
- Hybrid search in ONE query: cosine (`<=>`) over the embeddings and full-text search with the
  English and Portuguese stemmers over folded text (no accents), fused with RRF (k = 60).
- `embedding vector` has no fixed dimension: a client's corpus is small, an exact scan per
  client is milliseconds, and changing the embedding model needs no table rebuild. Rows from
  another model are skipped by the dense side (lexical still finds them) until you click
  **Vetorizar o que falta** (`POST /tenants/:id/knowledge/reindex`).
- Embeddings are **built in**: with no configuration the server runs a small multilingual model
  (`Xenova/multilingual-e5-small`, 384 dims, Portuguese included) in-process on the CPU. No key,
  no extra service. It is downloaded once (~130 MB) into `PRESS_DATA_DIR/models` at startup and
  cached; until it is ready, or if it cannot load, documents are saved and searched lexically and
  **Vetorizar o que falta** fills the vectors in later. `EMBED_LOCAL_MODEL` picks another ONNX
  model from Hugging Face, `EMBED_MODELS_DIR` moves the cache.
- An external OpenAI-compatible `/embeddings` API is optional: set `EMBED_API_KEY` (plus
  `EMBED_BASE_URL`, `EMBED_MODEL`, optional `EMBED_DIM`, `EMBED_INPUT_TYPE`) and it is used instead.
  `EMBED_PROVIDER` forces `local`, `api` or `off` (lexical only).
- Unchanged documents are never re-embedded (content hash + model id per document).
- Every row carries `tenant_id` and every query filters by it in the SQL.

Local: `docker compose up -d postgres` and
`DATABASE_URL=postgresql://press:press@localhost:5432/press`.

`DATABASE_URL` is required: the whole platform is on Postgres, not only knowledge (clients,
versions, users, conversations, runs, audit; see [architecture.md](architecture.md)). The Postgres pool is shared (`packages/core/src/db.js`):
any module that needs Postgres takes it from there.

## Collections and documents

Every chunk has a content-addressed id (`chunkId`, `c1:…`) derived from its document, the
document's revision, its position, its text and the collection's chunk settings. Changing
`chunk_size` or `chunk_overlap` re-chunks every document of the collection and moves those ids:
run `pnpm eval:retrieval check <labels> --fix` afterwards ([evals.md](evals.md#retrieval-evals-and-chunk-drift)).

- A collection has a slug, a name, a description and its chunking: `chunk_size` (200–4000
  characters, default 900) and `chunk_overlap` (default 120). Changing the chunking rechunks
  its documents. Chunks split on headings, then paragraphs, then sentences, and carry the
  nearest heading so a chunk read alone still says what it is about.
- Documents arrive by: text/markdown (editor or assistant), **URL import** (one page, or up to
  25 pages of the same site and section; reimporting a URL updates it in place), and **file
  upload** — drag and drop in Studio → Conhecimento, or the file picker (`.pdf .docx .txt .md .csv
  .json .html`, 10 MB each; a CSV row becomes one `coluna: valor` block). A PDF needs a text layer:
  a scanned PDF is refused with a message (it would need OCR).
- URL imports go through the same egress check as plugins: private addresses and hosts
  outside the global allowlist are refused, redirects to another site are not followed.
- Documents without a collection land in `geral`, created on first use.

## Connectors

Built-in connector plugins (Plugins tab; credentials are per client and never exported):

| Plugin | Service | Auth |
|---|---|---|
| `vertex_ai_search` | Google Vertex AI Search — search apps (Agent Builder / AI Applications / Agentspace) and data stores | service-account JSON (role *Discovery Engine Viewer*) |
| `azure_ai_search` | Azure AI Search — keyword, semantic ranker, hybrid with an integrated vectorizer | query key |
| `bedrock_knowledge_base` | Amazon Bedrock Knowledge Bases (Retrieve API) | IAM key with `bedrock:Retrieve`, signed with SigV4 |
| `elasticsearch` | Elasticsearch, Elastic Cloud, OpenSearch — multi_match or `semantic` | API key or basic |
| `pinecone` | Pinecone index with integrated embedding (text search, optional rerank) | API key |
| `openai_vector_store` | OpenAI vector stores (file search) | API key |
| `rag_http` | anything else over HTTP: Qdrant/Weaviate gateways, LlamaIndex, Dify, n8n… — body template with `{{query}}`/`{{k}}`, response mapped by dotted paths | optional `Authorization` header |

Write your own: a plugin with a `retriever` is a connector.

```js
import { definePressPlugin } from '../../packages/core/src/sdk.js'

export default definePressPlugin({
  id: 'my_search', name: 'Minha busca', description: '…', version: '1.0.0', category: 'conhecimento',
  permissions: ['network:search.example.com'],
  settings: [{ key: 'api_key', label: 'Chave', type: 'secret' }],
  retriever: {
    label: 'Minha busca',
    async search(query, { k }, ctx) {
      const r = await ctx.fetch(`https://search.example.com/q?text=${encodeURIComponent(query)}&n=${k}`,
        { headers: { authorization: ctx.settings.api_key }, signal: ctx.signal })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return (await r.json()).items.map(i => ({ title: i.title, text: i.snippet, url: i.link }))
    },
  },
})
```

The SDK also exports `googleAccessToken`, `signAwsRequest`, `getPath` and `asText` for
connector authors.

## Agent sources

`agents[].sources` is a list of collection slugs and `plugin:<id>`; `*`, `collections:*` and
`plugins:*` are wildcards. Absent means everything enabled for the client, including
collections created later.

```yaml
collections:
  - { slug: precos, name: Preços, description: Tabela de preços particular }
  - { slug: faq, name: Perguntas frequentes, chunk_size: 600 }
spec:
  agents:
    - slug: vendas
      name: Vendas
      sources: [precos, plugin:vertex_ai_search]
knowledge:
  - title: Tabela 2026
    collection: precos
    text: |
      # Tabela de preços …
```

## The knowledge assistant

Studio → Conhecimento → **Assistente de conhecimento** (needs `knowledge.edit`). It
understands the business, proposes collections, imports pages and text, tests retrieval with
realistic customer questions, sets each agent's sources (in the draft: publish afterwards) and
turns connectors on with their non-secret settings.

Guarantees:

- It runs on the same roster, execution guard, step cap (12) and budget as customer agents, and
  each call is recorded as a run with channel `assistant`.
- Its tools resolve the client and the Studio user from the roster and re-check that user's
  permissions on every call (`knowledge.edit`, `agents.edit`, `plugins.toggle`,
  `plugins.configure`). Every change is audited with `via: assistant`.
- It never stores a secret: `secret` settings are refused even if the model passes one; the
  operator types credentials in the Plugins form.
- Deletions need an explicit confirmation from the operator.
- Without a model key it still works in a reduced form: a URL imports it, a question ending in
  `?` tests the search, anything else shows the overview.

## API

| Route | |
|---|---|
| `GET /tenants/:id/knowledge/status` | backend, embeddings model, collections, chunk stats, connectors |
| `GET/POST /tenants/:id/knowledge/collections`, `DELETE …/collections/:slug` | collections |
| `GET /tenants/:id/knowledge?collection=` | documents |
| `POST /tenants/:id/knowledge` · `PUT/DELETE …/:doc` | text documents (`collection`, `title`, `text`) |
| `POST /tenants/:id/knowledge/import-url` | `{ url, maxPages, collection }` |
| `POST /tenants/:id/knowledge/upload` | `{ filename, content, encoding?: 'base64', collection }` (15 MB body; base64 required for pdf/docx) |
| `POST /tenants/:id/knowledge/search` | `{ q, sources?, k? }` → `{ hits, errors, searched }` |
| `POST /tenants/:id/knowledge/reindex` | re-embed what is missing or from another model |
| `GET /tenants/:id/knowledge/corpus` · `POST …/retrieval/candidates` · `POST …/retrieval/check` | retrieval evals with chunk-drift detection ([evals.md](evals.md#retrieval-evals-and-chunk-drift)) |
| `POST /tenants/:id/assistant` (SSE) · `…/assistant/reset` | the assistant |

## Testing

`pnpm test` covers chunking, extraction, the crawler, fusion, sources per agent, every
connector's request and response mapping, SigV4 (official test vector), the Google JWT grant,
the assistant's permission checks and the HTTP routes. The Postgres suite runs against a real
database when `TEST_DATABASE_URL` is set:

```bash
TEST_DATABASE_URL=postgresql://press:press@localhost:5432/press_test node --test test/pgvector.test.mjs
```
