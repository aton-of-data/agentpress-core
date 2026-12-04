import { definePressPlugin, asText } from '../../packages/core/src/sdk.js'

/** Azure AI Search (ex-Cognitive Search): keyword, semantic ranker or the index's integrated vectorizer. */
export function azureRequest(s, query, k) {
  let base
  try { base = new URL(String(s.endpoint ?? '')) } catch { throw new Error('endpoint inválido (ex.: https://meu-servico.search.windows.net)') }
  if (base.protocol !== 'https:') throw new Error('endpoint precisa ser https')
  if (!/^[a-z0-9][a-z0-9-_]{0,127}$/i.test(s.index ?? '')) throw new Error('índice ausente ou inválido')
  const url = `${base.origin}/indexes/${encodeURIComponent(s.index)}/docs/search?api-version=${encodeURIComponent(s.api_version || '2024-07-01')}`
  const body = { search: query, top: k, count: false }
  if (s.mode === 'semantic' || s.mode === 'hybrid') {
    body.queryType = 'semantic'
    if (s.semantic_config) body.semanticConfiguration = s.semantic_config
    body.captions = 'extractive'
  }
  if (s.mode === 'hybrid' && s.vector_field) body.vectorQueries = [{ kind: 'text', text: query, fields: s.vector_field, k }]
  if (s.filter) body.filter = s.filter
  return { url, body }
}

export function azureHits(data, s) {
  const tf = s.title_field || 'title', cf = s.content_field || 'content', uf = s.url_field || 'url'
  return (data.value ?? []).map(d => ({
    id: d.id ?? d.key,
    title: asText(d[tf] ?? ''),
    text: asText((d['@search.captions'] ?? []).map(c => c.text).join('\n') || d[cf] || ''),
    url: d[uf] ? String(d[uf]) : undefined,
    score: d['@search.rerankerScore'] ?? d['@search.score'],
  })).filter(h => h.text)
}

export default definePressPlugin({
  id: 'azure_ai_search',
  name: 'Azure AI Search',
  description: 'Conecta um índice do Azure AI Search (busca por palavras, ranker semântico ou híbrido com vetorizador integrado).',
  version: '1.0.0',
  category: 'conhecimento',
  permissions: ['network:*'],
  settings: [
    { key: 'endpoint', label: 'Endpoint', type: 'string', help: 'https://<serviço>.search.windows.net' },
    { key: 'index', label: 'Índice', type: 'string' },
    { key: 'api_key', label: 'Chave de consulta (query key)', type: 'secret' },
    { key: 'mode', label: 'Modo', type: 'select', options: ['keyword', 'semantic', 'hybrid'], default: 'semantic' },
    { key: 'semantic_config', label: 'Configuração semântica', type: 'string' },
    { key: 'vector_field', label: 'Campo vetorial (modo híbrido)', type: 'string', help: 'Exige vetorizador integrado no índice.' },
    { key: 'title_field', label: 'Campo de título', type: 'string', default: 'title' },
    { key: 'content_field', label: 'Campo de conteúdo', type: 'string', default: 'content' },
    { key: 'url_field', label: 'Campo de link', type: 'string', default: 'url' },
    { key: 'filter', label: 'Filtro OData (opcional)', type: 'string' },
    { key: 'api_version', label: 'Versão da API', type: 'string', default: '2024-07-01' },
  ],
  retriever: {
    label: 'Azure AI Search',
    async search(query, { k }, ctx) {
      const s = ctx.settings
      if (!s.api_key) throw new Error('configure a chave de consulta')
      const { url, body } = azureRequest(s, query, k)
      const res = await ctx.fetch(url, { method: 'POST', headers: { 'api-key': s.api_key, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctx.signal })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(`Azure AI Search HTTP ${res.status}: ${data.error?.message ?? ''}`.slice(0, 300))
      return azureHits(data, s).slice(0, k)
    },
  },
})
