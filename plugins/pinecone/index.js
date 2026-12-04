import { definePressPlugin, asText } from '../../packages/core/src/sdk.js'

/** Pinecone index with integrated embedding: text in, hits out (no embedding call on our side). */
export function pineconeRequest(s, query, k) {
  const host = String(s.index_host ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, '')
  if (!/^[a-z0-9.-]+\.pinecone\.io$/.test(host)) throw new Error('host do índice inválido (ex.: meu-indice-abc123.svc.aped-1234.pinecone.io)')
  const ns = s.namespace || '__default__'
  const fields = [s.text_field || 'text', s.title_field || 'title', s.url_field || 'url']
  const body = { query: { inputs: { text: query }, top_k: k }, fields }
  if (s.rerank_model) body.rerank = { model: s.rerank_model, rank_fields: [fields[0]], top_n: k }
  return { url: `https://${host}/records/namespaces/${encodeURIComponent(ns)}/search`, body }
}

export function pineconeHits(data, s) {
  return (data.result?.hits ?? []).map(h => ({
    id: h._id, score: h._score,
    title: asText(h.fields?.[s.title_field || 'title'] ?? h._id), text: asText(h.fields?.[s.text_field || 'text'] ?? ''),
    url: h.fields?.[s.url_field || 'url'] ? String(h.fields[s.url_field || 'url']) : undefined,
  })).filter(h => h.text)
}

export default definePressPlugin({
  id: 'pinecone',
  name: 'Pinecone',
  description: 'Conecta um índice do Pinecone com embedding integrado (busca por texto, rerank opcional).',
  version: '1.0.0',
  category: 'conhecimento',
  permissions: ['network:*'],
  settings: [
    { key: 'index_host', label: 'Host do índice', type: 'string' },
    { key: 'namespace', label: 'Namespace', type: 'string', default: '__default__' },
    { key: 'api_key', label: 'API key', type: 'secret' },
    { key: 'text_field', label: 'Campo de texto', type: 'string', default: 'text' },
    { key: 'title_field', label: 'Campo de título', type: 'string', default: 'title' },
    { key: 'url_field', label: 'Campo de link', type: 'string', default: 'url' },
    { key: 'rerank_model', label: 'Modelo de rerank (opcional)', type: 'string', help: 'ex.: bge-reranker-v2-m3' },
  ],
  retriever: {
    label: 'Pinecone',
    async search(query, { k }, ctx) {
      const s = ctx.settings
      if (!s.api_key) throw new Error('configure a API key')
      const { url, body } = pineconeRequest(s, query, k)
      const res = await ctx.fetch(url, { method: 'POST', headers: { 'Api-Key': s.api_key, 'X-Pinecone-API-Version': '2025-04', 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctx.signal })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(`Pinecone HTTP ${res.status}: ${data.error?.message ?? data.message ?? ''}`.slice(0, 300))
      return pineconeHits(data, s).slice(0, k)
    },
  },
})
