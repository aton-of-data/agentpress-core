import { definePressPlugin, googleAccessToken, asText } from '../../packages/core/src/sdk.js'

/**
 * Google Vertex AI Search (Agent Builder / "AI Applications" search apps and
 * data stores, the same engine behind Agentspace). Uses the Discovery Engine
 * `servingConfigs:search` API with a service account of the client's project.
 */
const HOST = { global: 'discoveryengine.googleapis.com', us: 'us-discoveryengine.googleapis.com', eu: 'eu-discoveryengine.googleapis.com' }
const ID = /^[a-zA-Z0-9_-]{1,128}$/

export function vertexRequest(s, query, k) {
  const location = HOST[s.location] ? s.location : 'global'
  for (const [f, v] of [['project_id', s.project_id], ['id', s.resource_id], ['serving_config', s.serving_config || 'default_search']]) {
    if (!ID.test(String(v ?? ''))) throw new Error(`configuração ${f} ausente ou inválida`)
  }
  const kind = s.resource_type === 'data_store' ? 'dataStores' : 'engines'
  const url = `https://${HOST[location]}/v1/projects/${s.project_id}/locations/${location}/collections/default_collection/${kind}/${s.resource_id}/servingConfigs/${s.serving_config || 'default_search'}:search`
  const body = { query, pageSize: k, queryExpansionSpec: { condition: 'AUTO' }, spellCorrectionSpec: { mode: 'AUTO' } }
  if (s.language_code) body.languageCode = s.language_code
  if (s.filter) body.filter = s.filter
  if (s.content_mode !== 'structured') {
    body.contentSearchSpec = { snippetSpec: { returnSnippet: true } }
    if (s.content_mode === 'extractive') body.contentSearchSpec.extractiveContentSpec = { maxExtractiveAnswerCount: 1, maxExtractiveSegmentCount: 2 }
  }
  return { url, body }
}

export function vertexHits(data) {
  return (data.results ?? []).map(r => {
    const d = r.document ?? {}
    const derived = d.derivedStructData ?? {}
    const struct = d.structData ?? {}
    const text = [
      ...(derived.extractive_answers ?? []).map(a => a.content),
      ...(derived.extractive_segments ?? []).map(a => a.content),
      ...(derived.snippets ?? []).map(a => a.snippet).filter(x => x && !/No snippet is available/i.test(x)),
    ].map(asText).filter(Boolean).join('\n') || asText(struct.content ?? struct.text ?? struct.description ?? (Object.keys(struct).length ? struct : ''))
    return { id: d.id, title: asText(derived.title ?? struct.title ?? struct.name ?? d.id), text, url: derived.link ?? struct.url ?? struct.uri }
  }).filter(h => h.text)
}

export default definePressPlugin({
  id: 'vertex_ai_search',
  name: 'Google Vertex AI Search',
  description: 'Conecta um app de busca ou data store do Vertex AI Search (Agent Builder / AI Applications / Agentspace). O agente passa a buscar nos sites, PDFs e dados estruturados indexados no Google Cloud do cliente.',
  version: '1.0.0',
  category: 'conhecimento',
  permissions: ['network:discoveryengine.googleapis.com', 'network:us-discoveryengine.googleapis.com', 'network:eu-discoveryengine.googleapis.com', 'network:oauth2.googleapis.com'],
  settings: [
    { key: 'project_id', label: 'ID do projeto Google Cloud', type: 'string' },
    { key: 'location', label: 'Local', type: 'select', options: ['global', 'us', 'eu'], default: 'global' },
    { key: 'resource_type', label: 'Tipo', type: 'select', options: ['engine', 'data_store'], default: 'engine', help: 'engine = app de busca (recomendado); data_store = um data store direto.' },
    { key: 'resource_id', label: 'ID do app (engine) ou data store', type: 'string' },
    { key: 'serving_config', label: 'Serving config', type: 'string', default: 'default_search' },
    { key: 'content_mode', label: 'Conteúdo', type: 'select', options: ['snippets', 'extractive', 'structured'], default: 'snippets', help: 'extractive exige a edição Enterprise; structured para dados estruturados.' },
    { key: 'language_code', label: 'Idioma (opcional)', type: 'string', default: 'pt-BR' },
    { key: 'filter', label: 'Filtro (opcional)', type: 'string', help: 'Sintaxe de filtro do Vertex AI Search.' },
    { key: 'service_account_json', label: 'Chave JSON da conta de serviço', type: 'secret', help: 'Papel "Discovery Engine Viewer" no projeto. Cole o conteúdo do arquivo .json.' },
  ],
  retriever: {
    label: 'Vertex AI Search',
    async search(query, { k }, ctx) {
      const s = ctx.settings
      if (!s.service_account_json) throw new Error('configure a chave da conta de serviço')
      const { url, body } = vertexRequest(s, query, k)
      const token = await googleAccessToken(s.service_account_json, { fetchFn: ctx.fetch })
      const res = await ctx.fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctx.signal })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(`Vertex AI Search HTTP ${res.status}: ${data.error?.message ?? ''}`.slice(0, 300))
      return vertexHits(data).slice(0, k)
    },
  },
})
