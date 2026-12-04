import { definePressPlugin, asText, getPath } from '../../packages/core/src/sdk.js'

/** Elasticsearch, Elastic Cloud and OpenSearch: multi_match (BM25) or semantic over a semantic_text field. */
export function esRequest(s, query, k) {
  let base
  try { base = new URL(String(s.url ?? '')) } catch { throw new Error('URL do cluster inválida') }
  if (!['https:', 'http:'].includes(base.protocol)) throw new Error('URL do cluster precisa ser http(s)')
  if (!/^[a-z0-9][a-z0-9._,*-]{0,254}$/.test(s.index ?? '')) throw new Error('índice ausente ou inválido')
  const tf = s.title_field || 'title', cf = s.content_field || 'content'
  const query_ = s.mode === 'semantic'
    ? { semantic: { field: s.semantic_field || cf, query } }
    : { multi_match: { query, fields: [`${tf}^2`, cf], type: 'best_fields', fuzziness: 'AUTO' } }
  const body = { size: k, query: query_, highlight: { fields: { [cf]: { fragment_size: 400, number_of_fragments: 2 } } } }
  return { url: `${base.origin}${base.pathname.replace(/\/+$/, '')}/${s.index}/_search`, body }
}

export function esHits(data, s) {
  const tf = s.title_field || 'title', cf = s.content_field || 'content', uf = s.url_field || 'url'
  return (data.hits?.hits ?? []).map(h => ({
    id: h._id, title: asText(getPath(h._source, tf) ?? h._id), score: h._score,
    text: asText(h.highlight?.[cf]?.join(' … ') || getPath(h._source, cf) || ''),
    url: getPath(h._source, uf) ? String(getPath(h._source, uf)) : undefined,
  })).filter(h => h.text)
}

export default definePressPlugin({
  id: 'elasticsearch',
  name: 'Elasticsearch / OpenSearch',
  description: 'Conecta um índice do Elasticsearch, Elastic Cloud ou OpenSearch (busca por palavras ou semântica com semantic_text).',
  version: '1.0.0',
  category: 'conhecimento',
  permissions: ['network:*'],
  settings: [
    { key: 'url', label: 'URL do cluster', type: 'string', help: 'ex.: https://meu-deploy.es.us-east-1.aws.elastic.cloud' },
    { key: 'index', label: 'Índice (ou padrão)', type: 'string' },
    { key: 'auth', label: 'Autenticação', type: 'select', options: ['api_key', 'basic', 'none'], default: 'api_key' },
    { key: 'api_key', label: 'API key (base64)', type: 'secret' },
    { key: 'username', label: 'Usuário (basic)', type: 'string' },
    { key: 'password', label: 'Senha (basic)', type: 'secret' },
    { key: 'mode', label: 'Modo', type: 'select', options: ['keyword', 'semantic'], default: 'keyword' },
    { key: 'semantic_field', label: 'Campo semantic_text (modo semântico)', type: 'string' },
    { key: 'title_field', label: 'Campo de título', type: 'string', default: 'title' },
    { key: 'content_field', label: 'Campo de conteúdo', type: 'string', default: 'content' },
    { key: 'url_field', label: 'Campo de link', type: 'string', default: 'url' },
  ],
  retriever: {
    label: 'Elasticsearch',
    async search(query, { k }, ctx) {
      const s = ctx.settings
      const { url, body } = esRequest(s, query, k)
      const headers = { 'content-type': 'application/json' }
      if (s.auth === 'api_key') { if (!s.api_key) throw new Error('configure a API key'); headers.authorization = `ApiKey ${s.api_key}` }
      if (s.auth === 'basic') headers.authorization = `Basic ${Buffer.from(`${s.username ?? ''}:${s.password ?? ''}`).toString('base64')}`
      const res = await ctx.fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctx.signal })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(`Elasticsearch HTTP ${res.status}: ${data.error?.reason ?? data.error?.type ?? ''}`.slice(0, 300))
      return esHits(data, s).slice(0, k)
    },
  },
})
