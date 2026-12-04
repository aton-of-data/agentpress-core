import { definePressPlugin, asText, getPath } from '../../packages/core/src/sdk.js'

/**
 * Any retrieval API over HTTP: Qdrant/Weaviate/Chroma gateways, LlamaIndex or
 * LangServe retrievers, Dify, n8n, a company search. The body template takes
 * `{{query}}` and `{{k}}`; the response is mapped with dotted paths.
 */
export function fillTemplate(tpl, vars) {
  const walk = v => {
    if (typeof v === 'string') {
      const whole = /^\{\{(\w+)\}\}$/.exec(v)
      if (whole && whole[1] in vars) return vars[whole[1]]
      return v.replace(/\{\{(\w+)\}\}/g, (m, name) => (name in vars ? String(vars[name]) : m))
    }
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
    return v
  }
  return walk(tpl)
}

export function httpHits(data, s) {
  const list = getPath(data, s.results_path || '')
  if (!Array.isArray(list)) throw new Error(`a resposta não tem uma lista em "${s.results_path || '(raiz)'}"`)
  return list.map((r, i) => ({
    id: String(getPath(r, s.id_field || 'id') ?? i),
    title: asText(getPath(r, s.title_field || 'title') ?? ''),
    text: asText(getPath(r, s.text_field || 'text') ?? ''),
    url: getPath(r, s.url_field || 'url') ? String(getPath(r, s.url_field || 'url')) : undefined,
    score: typeof getPath(r, s.score_field || 'score') === 'number' ? getPath(r, s.score_field || 'score') : undefined,
  })).filter(h => h.text)
}

export default definePressPlugin({
  id: 'rag_http',
  name: 'Retriever HTTP (genérico)',
  description: 'Conecta qualquer API de busca/RAG por HTTP (Qdrant, Weaviate, LlamaIndex, Dify, n8n, busca interna) mapeando a resposta por caminhos.',
  version: '1.0.0',
  category: 'conhecimento',
  permissions: ['network:*'],
  settings: [
    { key: 'url', label: 'URL', type: 'string' },
    { key: 'method', label: 'Método', type: 'select', options: ['POST', 'GET'], default: 'POST' },
    { key: 'auth_header', label: 'Cabeçalho Authorization (opcional)', type: 'secret' },
    { key: 'body_template', label: 'Corpo (JSON)', type: 'json', default: { query: '{{query}}', top_k: '{{k}}' }, help: 'Use {{query}} e {{k}}. Em GET vira query string.' },
    { key: 'results_path', label: 'Caminho da lista de resultados', type: 'string', default: 'results', help: 'ex.: data.hits, result.points' },
    { key: 'title_field', label: 'Campo de título', type: 'string', default: 'title' },
    { key: 'text_field', label: 'Campo de texto', type: 'string', default: 'text', help: 'ex.: payload.text' },
    { key: 'url_field', label: 'Campo de link', type: 'string', default: 'url' },
    { key: 'score_field', label: 'Campo de score', type: 'string', default: 'score' },
  ],
  retriever: {
    label: 'Retriever HTTP',
    async search(query, { k }, ctx) {
      const s = ctx.settings
      let url
      try { url = new URL(String(s.url ?? '')) } catch { throw new Error('URL inválida') }
      const vars = { query, k }
      const tpl = typeof s.body_template === 'string' ? JSON.parse(s.body_template) : (s.body_template ?? { query: '{{query}}', top_k: '{{k}}' })
      const body = fillTemplate(tpl, vars)
      const init = { method: s.method === 'GET' ? 'GET' : 'POST', headers: { accept: 'application/json' }, signal: ctx.signal }
      if (s.auth_header) init.headers.authorization = s.auth_header
      if (init.method === 'GET') for (const [key, v] of Object.entries(body ?? {})) url.searchParams.set(key, typeof v === 'object' ? JSON.stringify(v) : String(v))
      else { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json' }
      const res = await ctx.fetch(url.href, init)
      const text = (await res.text()).slice(0, 500_000)
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`)
      let data
      try { data = JSON.parse(text) } catch { throw new Error('a resposta não é JSON') }
      return httpHits(data, s).slice(0, k)
    },
  },
})
