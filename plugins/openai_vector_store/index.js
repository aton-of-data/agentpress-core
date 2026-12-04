import { definePressPlugin, asText } from '../../packages/core/src/sdk.js'

/** OpenAI vector stores (the "file search" index): the /search endpoint, retrieval only. */
export default definePressPlugin({
  id: 'openai_vector_store',
  name: 'OpenAI Vector Store',
  description: 'Conecta um vector store da OpenAI (os arquivos já enviados para file search) e busca neles.',
  version: '1.0.0',
  category: 'conhecimento',
  permissions: ['network:api.openai.com'],
  settings: [
    { key: 'vector_store_id', label: 'ID do vector store', type: 'string', help: 'vs_…' },
    { key: 'api_key', label: 'API key da OpenAI', type: 'secret' },
    { key: 'rewrite_query', label: 'Reescrever a pergunta', type: 'boolean', default: false },
  ],
  retriever: {
    label: 'OpenAI Vector Store',
    async search(query, { k }, ctx) {
      const s = ctx.settings
      if (!/^vs_[A-Za-z0-9]+$/.test(s.vector_store_id ?? '')) throw new Error('ID do vector store inválido')
      if (!s.api_key) throw new Error('configure a API key')
      const res = await ctx.fetch(`https://api.openai.com/v1/vector_stores/${s.vector_store_id}/search`, {
        method: 'POST', headers: { authorization: `Bearer ${s.api_key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ query, max_num_results: k, rewrite_query: !!s.rewrite_query }), signal: ctx.signal,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}: ${data.error?.message ?? ''}`.slice(0, 300))
      return (data.data ?? []).map(d => ({ id: `${d.file_id}`, title: d.filename ?? d.file_id, score: d.score, text: asText((d.content ?? []).filter(c => c.type === 'text').map(c => c.text)) })).filter(h => h.text).slice(0, k)
    },
  },
})
