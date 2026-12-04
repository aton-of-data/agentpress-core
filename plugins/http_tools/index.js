import { definePressPlugin, clamp, hasPlaceholderInOrigin } from '../../packages/core/src/sdk.js'

/**
 * Declarative HTTP tools from the client's own spec (`spec.tools`): name,
 * description, method, url, parameters, timeout_s.
 * Each one becomes a tool on THAT client's agents only (registered in the
 * agent scope, never globally), and every request goes through the
 * egress-checked ctx.fetch.
 */
export default definePressPlugin({
  id: 'http_tools',
  name: 'Ferramentas HTTP',
  description: 'Transforma as integrações declaradas no spec do cliente (APIs de agenda, pedidos, estoque) em ferramentas do agente.',
  version: '1.0.0',
  category: 'integrações',
  permissions: ['network:*'],
  settings: [{ key: 'auth_header', label: 'Cabeçalho Authorization (opcional)', type: 'secret' }],
  impliedBy: spec => !!spec.tools?.length,
  specTools(spec) {
    // A spec saved before the host-placeholder rule existed is refused here too.
    return (spec.tools ?? []).filter(t => /^[a-zA-Z0-9_-]{1,64}$/.test(t.name ?? '') && t.url && !hasPlaceholderInOrigin(t.url)).map(t => ({
      name: t.name,
      description: String(t.description ?? t.name).trim(),
      parameters: Object.fromEntries(Object.entries(t.parameters ?? {}).map(([k, v]) => [k, { type: v.type ?? 'string', description: v.description ?? k }])),
      required: Object.keys(t.parameters ?? {}),
      async execute(args, ctx) {
        const method = String(t.method ?? 'GET').toUpperCase()
        // `{param}` placeholders in the URL are filled first and removed from the query.
        const rest = { ...args }
        const templateOrigin = new URL(String(t.url).replace(/\{[a-zA-Z0-9_]+\}/g, 'x')).origin
        const href = String(t.url).replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, k) => { const v = rest[k]; delete rest[k]; return encodeURIComponent(String(v ?? '')) })
        const url = new URL(href)
        if (url.origin !== templateOrigin) throw new Error('a URL da ferramenta mudou de host; chamada recusada')
        const init = { method, headers: { accept: 'application/json' } }
        if (ctx.settings.auth_header) init.headers.authorization = ctx.settings.auth_header
        if (method === 'GET') for (const [k, v] of Object.entries(rest)) url.searchParams.set(k, String(v))
        else { init.body = JSON.stringify(rest); init.headers['content-type'] = 'application/json' }
        const timeout = AbortSignal.timeout(clamp(t.timeout_s, 8, 1, 30) * 1000)
        const res = await ctx.fetch(url.href, { ...init, signal: AbortSignal.any([timeout, ctx.signal].filter(Boolean)) })
        const body = (await res.text()).slice(0, 8000)
        let data
        try { data = JSON.parse(body) } catch { data = body }
        return { status: res.status, data }
      },
    }))
  },
})
