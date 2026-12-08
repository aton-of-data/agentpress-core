// Starter for a new plugin. Folders starting with "_" are not loaded: copy this
// folder to plugins/<your_id>/ and edit. Guide: docs/plugins.md
import { definePressPlugin, clamp } from '../../packages/core/src/sdk.js'

export default definePressPlugin({
  id: 'my_plugin',
  name: 'Meu plugin',
  description: 'Uma frase que o dono do cliente lê em Studio → Plugins.',
  version: '0.1.0',
  // The platform versions this plugin supports; the core skips it on any other (docs/plugins.md).
  requires: '^1.0.0',
  category: 'utilidades',
  // Declare only what you use; Studio shows these to whoever enables the plugin.
  permissions: ['network:api.example.com'],
  // An external tool with OAuth: declare `connection` instead of asking for a key (docs/plugins.md).
  settings: [
    { key: 'api_key', label: 'Chave da API', type: 'secret' },
    { key: 'max_items', label: 'Itens por resposta', type: 'number', default: 5 },
  ],
  tools: [{
    name: 'my_plugin_lookup',
    description: 'What the MODEL reads: when to call this tool and what it returns.',
    parameters: { code: { type: 'string', description: 'product code' } },
    required: ['code'],
    async execute({ code }, ctx) {
      // ctx.tenant / ctx.conversation come from the core's roster, never from the model.
      const res = await ctx.fetch(`https://api.example.com/items/${encodeURIComponent(String(code))}`, {
        headers: { authorization: `Bearer ${ctx.settings.api_key}` },
      })
      if (!res.ok) return { error: `HTTP ${res.status}` }
      const data = await res.json()
      return { items: (data.items ?? []).slice(0, clamp(ctx.settings.max_items, 5, 1, 20)) }
    },
  }],
})
