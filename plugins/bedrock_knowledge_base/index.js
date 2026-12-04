import { definePressPlugin, signAwsRequest, asText } from '../../packages/core/src/sdk.js'

/** Amazon Bedrock Knowledge Bases: the Retrieve API (no generation; the agent writes the answer). */
const REGION = /^[a-z]{2}(-gov)?-[a-z]+-\d$/

export function bedrockRequest(s, query, k) {
  if (!REGION.test(s.region ?? '')) throw new Error('região AWS inválida (ex.: us-east-1)')
  if (!/^[A-Za-z0-9]{1,20}$/.test(s.knowledge_base_id ?? '')) throw new Error('ID da knowledge base ausente ou inválido')
  const url = `https://bedrock-agent-runtime.${s.region}.amazonaws.com/knowledgebases/${s.knowledge_base_id}/retrieve`
  const vector = { numberOfResults: k }
  if (s.search_type === 'HYBRID' || s.search_type === 'SEMANTIC') vector.overrideSearchType = s.search_type
  return { url, body: { retrievalQuery: { text: query }, retrievalConfiguration: { vectorSearchConfiguration: vector } } }
}

export function bedrockHits(data) {
  return (data.retrievalResults ?? []).map((r, i) => {
    const loc = r.location ?? {}
    const url = loc.webLocation?.url ?? loc.s3Location?.uri ?? loc.confluenceLocation?.url ?? loc.sharePointLocation?.url ?? loc.salesforceLocation?.url
    const meta = r.metadata ?? {}
    return { id: meta['x-amz-bedrock-kb-chunk-id'] ?? `${i}`, title: asText(meta.title ?? meta['x-amz-bedrock-kb-source-uri'] ?? url ?? 'Bedrock'), text: asText(r.content?.text ?? ''), url, score: r.score }
  }).filter(h => h.text)
}

export default definePressPlugin({
  id: 'bedrock_knowledge_base',
  name: 'Amazon Bedrock Knowledge Bases',
  description: 'Conecta uma Knowledge Base do Amazon Bedrock (S3, Confluence, SharePoint, Salesforce, web crawler) pela API Retrieve.',
  version: '1.0.0',
  category: 'conhecimento',
  permissions: ['network:*'],
  settings: [
    { key: 'region', label: 'Região', type: 'string', default: 'us-east-1' },
    { key: 'knowledge_base_id', label: 'ID da knowledge base', type: 'string' },
    { key: 'search_type', label: 'Tipo de busca', type: 'select', options: ['DEFAULT', 'HYBRID', 'SEMANTIC'], default: 'DEFAULT' },
    { key: 'access_key_id', label: 'Access key ID', type: 'secret', help: 'Usuário IAM só com bedrock:Retrieve nesta knowledge base.' },
    { key: 'secret_access_key', label: 'Secret access key', type: 'secret' },
    { key: 'session_token', label: 'Session token (opcional)', type: 'secret' },
  ],
  retriever: {
    label: 'Bedrock Knowledge Base',
    async search(query, { k }, ctx) {
      const s = ctx.settings
      const { url, body } = bedrockRequest(s, query, k)
      const payload = JSON.stringify(body)
      const headers = signAwsRequest({
        method: 'POST', url, body: payload, region: s.region, service: 'bedrock',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        accessKeyId: s.access_key_id, secretAccessKey: s.secret_access_key, sessionToken: s.session_token || undefined,
      })
      const res = await ctx.fetch(url, { method: 'POST', headers, body: payload, signal: ctx.signal })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(`Bedrock HTTP ${res.status}: ${data.message ?? data.Message ?? ''}`.slice(0, 300))
      return bedrockHits(data).slice(0, k)
    },
  },
})
