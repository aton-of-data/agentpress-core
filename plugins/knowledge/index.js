import { clamp, definePressPlugin, fold, KNOWLEDGE_TOOL, searchTerms } from '../../packages/core/src/sdk.js'

/**
 * Drop markdown the model copies into chat, one sentence or list item per line, so
 * the structure of the document (headings, lists, table rows) survives. With a
 * cap, keep the sentences that share words with the query (the answer is often at
 * the end of a chunk) and fall back to a window around those words. Same budget,
 * the fact survives.
 */
export function factForModel(text, cap, query = '') {
  const raw = String(text ?? '').replace(/\*\*/g, '').replace(/^#{1,6} +/gm, '')
  const units = raw.split(/\n+|(?<=[.!?;:])\s+/).map(s => s.replace(/^[-*]\s*/, '').replace(/\s+/g, ' ').trim()).filter(s => s.length > 1)
  const clean = units.join('\n')
  if (!cap || clean.length <= cap) return clean
  const terms = searchTerms(query)
  const hits = units
    .map((u, i) => ({ u, i, score: terms.reduce((n, t) => n + (fold(u).includes(t) ? 1 : 0), 0) }))
    .filter(s => s.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
  const fitting = []
  let used = 0
  for (const h of hits) {
    if (h.u.length > cap) continue
    const extra = h.u.length + (fitting.length ? 1 : 0)
    if (fitting.length && used + extra > cap) continue
    fitting.push(h)
    used += h.u.length + 1
  }
  if (fitting.length) return fitting.sort((a, b) => a.i - b.i).map(h => h.u).join('\n')
  return windowClip(hits[0]?.u ?? clean, cap, terms)
}

function windowClip(text, cap, terms) {
  if (text.length <= cap) return text
  const folded = fold(text)
  let at = -1
  for (const t of terms) {
    const i = folded.indexOf(t)
    if (i >= 0 && (at < 0 || i < at)) at = i
  }
  let start = at > 0 ? Math.max(0, at - 24) : 0
  if (start > 0) {
    const sp = text.indexOf(' ', start)
    if (sp >= start && sp < at) start = sp + 1
  }
  let slice = text.slice(start, start + cap).trim()
  const stop = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('; '))
  if (stop > cap * 0.45) slice = slice.slice(0, stop + 1).trim()
  return slice
}

export default definePressPlugin({
  id: 'knowledge',
  name: 'Base de conhecimento',
  description: 'Busca nas coleções do cliente (Postgres + pgvector híbrido) e nos conectores ligados (Vertex AI Search, Azure AI Search, Bedrock, Elasticsearch, Pinecone…). Cada agente escolhe suas fontes em Agentes → Fontes de conhecimento.',
  version: '2.0.0',
  category: 'conhecimento',
  defaultEnabled: true,
  settings: [
    { key: 'top_k', label: 'Trechos por busca', type: 'number', default: 4, help: 'Mais trechos = respostas mais completas, porém mais tokens.' },
    { key: 'max_chars', label: 'Teto de caracteres por trecho', type: 'number', default: 0, help: '0 devolve o trecho inteiro. Um teto corta o que entra no modelo.' },
  ],
  evals: (_spec, { docs }) => docs.slice(0, 5).map((d, i) => ({
    id: `base-${i + 1}`, category: 'qualidade',
    turns: [{ say: `Me explica rapidamente: ${d.title}`, expect: { tools: [KNOWLEDGE_TOOL], max_questions: 1, judge: `Responde com base no documento "${d.title}", curto e correto, sem inventar, e termina com um próximo passo.` } }],
  })),
  tools: [{
    name: KNOWLEDGE_TOOL,
    formerly: ['search_knowledge'],
    description: 'Busca um fato nos documentos oficiais. Uma vez por mensagem, antes de afirmar função ou requisito. Devolve as frases que batem com a consulta.',
    parameters: { query: { type: 'string', description: 'o que procurar, com as palavras-chave da pergunta' } },
    required: ['query'],
    async execute({ query }, ctx) {
      const r = await ctx.press.searchKnowledge(String(query ?? '').slice(0, 500), clamp(ctx.settings.top_k, 4, 1, 8))
      // Unit tests run without the knowledge service: the store answers with a plain list.
      const hits = Array.isArray(r) ? r : r.hits
      const cap = clamp(ctx.settings.max_chars, 0, 0, 2000)
      const out = { hits: hits.map(h => ({ title: h.title, text: factForModel(h.text, cap, query), ...(h.source ? { source: h.source } : {}), ...(h.url ? { url: h.url } : {}) })) }
      if (!Array.isArray(r) && r.errors?.length) out.unavailable = r.errors.map(e => e.source)
      return out
    },
  }],
})
