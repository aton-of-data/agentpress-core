# Your first plugin

You will build `shipping_quote`: a tool that tells a customer what shipping costs. It has one
tool, two settings, one permission and a test. It takes about twenty minutes.

You need a working checkout (`pnpm install`, then [`pnpm dev`](../../README.md#quick-start) once)
and Postgres for the tests. Background: [plugins.md](../plugins.md).

## 1. Create the folder

```bash
pnpm create:plugin shipping_quote --name "Shipping quote"
```

This copies `plugins/_template/index.js` to `plugins/shipping_quote/index.js` and sets the id.
Inside a project made by the CLI, `agentpress plugin shipping_quote` does the same
([cli.md](../cli.md)). The id is `[a-z0-9_]`, 2 to 40 characters. It cannot be changed
later without breaking every client that turned the plugin on.

The core loads every folder under `plugins/` that does not start with `_`. Nothing else to register.

## 2. Put the rules in a pure file

Keep the logic apart from the SDK. A pure function is easy to test and cannot leak a secret.

```js
// file: plugins/shipping_quote/logic.js
/** Price multiplier by delivery zone. */
export const ZONES = Object.freeze({ near: 1, far: 1.6, remote: 2.4 })

const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback)

/**
 * The shipping fee for a parcel. The arguments come from the model, so every one is checked.
 * @param {{ weight_kg?: unknown, zone?: unknown }} args
 * @param {{ base_fee?: unknown, per_kg?: unknown }} settings
 */
export function quote(args, settings = {}) {
  const weight = Number(args?.weight_kg)
  if (!Number.isFinite(weight) || weight <= 0 || weight > 100) return { error: 'weight_kg must be a number from 0.1 to 100.' }
  const zone = String(args?.zone ?? '')
  if (!Object.hasOwn(ZONES, zone)) return { error: `zone must be one of: ${Object.keys(ZONES).join(', ')}.` }
  const raw = (num(settings.base_fee, 10) + num(settings.per_kg, 2) * weight) * ZONES[zone]
  return { zone, weight_kg: weight, fee: Math.round(raw * 100) / 100 }
}
```

Two habits to copy: bad input returns `{ error }` with a sentence the model can act on (it can
ask the customer again), and `Object.hasOwn` keeps a zone called `constructor` from passing.

## 3. Write the plugin

```js
// file: plugins/shipping_quote/index.js
import { definePressPlugin } from '../../packages/core/src/sdk.js'
import { quote } from './logic.js'

export default definePressPlugin({
  id: 'shipping_quote',
  name: 'Shipping quote',
  description: 'Estimates the shipping fee from weight and delivery zone, with the rates you set.',
  version: '0.1.0',
  category: 'sales',
  permissions: ['storage'],
  settings: [
    { key: 'base_fee', label: 'Base fee', type: 'number', default: 10, help: 'Charged on every parcel, in your currency.' },
    { key: 'per_kg', label: 'Fee per kg', type: 'number', default: 2 },
  ],
  tools: [{
    name: 'shipping_quote_estimate',
    description: 'Estimate the shipping fee for one parcel from its weight in kg and the delivery zone (near, far or remote). Call it when the customer asks what shipping costs. It is an estimate, not a promise.',
    parameters: {
      weight_kg: { type: 'number', description: 'Parcel weight in kilograms' },
      zone: { type: 'string', description: 'Delivery zone: near, far or remote' },
    },
    required: ['weight_kg', 'zone'],
    async execute(args, ctx) {
      const result = quote(args, ctx.settings)
      if (result.error) return result
      // `storage` is what allows ctx.kv. Without it, this line throws.
      await ctx.kv.set('quotes', Number(await ctx.kv.get('quotes') ?? 0) + 1)
      ctx.event('quoted', { zone: result.zone })
      return result
    },
  }],
})
```

What each part does:

| Part | Why |
|---|---|
| `id` | Prefix of every tool name. `test/architecture.test.mjs` fails if `shipping_quote_estimate` does not start with `shipping_quote_`. |
| `permissions: ['storage']` | The only door to `ctx.kv`. Studio shows the list to whoever turns the plugin on. Declare only what you use. |
| `settings` | Fields Studio renders. A `number` setting arrives in `ctx.settings` as a number: the default, the platform's value, or the client's, in that order. |
| `description` of the tool | What the model reads. Say when to call it and what it returns. |
| `required` | Parameters the model must send. Check them anyway: models send wrong types. |
| `ctx.event` | A custom analytics event, named `shipping_quote.quoted` in Observabilidade. |

Studio texts (`name`, `description`, labels) are shown as written. The platform's source
language is Portuguese: [theming-and-languages.md](theming-and-languages.md) says what that
means for a plugin written in English.

## 4. Write the test

Two kinds in one file: the pure rules, which need nothing, and the tool through the real plugin
registry, which proves the permission and the settings layers. The second needs Postgres.

```js
// file: test/shipping_quote.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import plugin from '../plugins/shipping_quote/index.js'
import { quote } from '../plugins/shipping_quote/logic.js'
import { fakeCtx, testStore } from './helpers.mjs'

test('quote: the fee follows weight, zone and the settings', () => {
  assert.deepEqual(quote({ weight_kg: 2, zone: 'near' }), { zone: 'near', weight_kg: 2, fee: 14 })
  assert.equal(quote({ weight_kg: 2, zone: 'far' }).fee, 22.4)
  assert.equal(quote({ weight_kg: 1, zone: 'near' }, { base_fee: 5, per_kg: 1 }).fee, 6)
})

test('quote: input from the model is never trusted', () => {
  for (const args of [{}, { weight_kg: 'heavy', zone: 'near' }, { weight_kg: 0, zone: 'near' }, { weight_kg: 101, zone: 'near' },
    { weight_kg: 1, zone: 'moon' }, { weight_kg: 1, zone: 'constructor' }, { weight_kg: 1 }]) {
    assert.match(quote(args).error, /must be/)
  }
  assert.equal(quote({ weight_kg: 1, zone: 'near' }, { base_fee: -5, per_kg: 'x' }).fee, 12, 'bad settings fall back to the defaults')
})

test('the definition is valid and the tool carries the plugin id', () => {
  const def = plugin.pressPlugin
  assert.equal(def.id, 'shipping_quote')
  assert.deepEqual(def.tools.map(t => t.name), ['shipping_quote_estimate'])
  assert.deepEqual(def.permissions, ['storage'])
})

test('through the registry: settings of the client apply, and storage works only with the permission', async t => {
  const { store, close } = await testStore()
  t.after(close)
  const registry = new PluginRegistry(fakeCtx(), store, { binding: () => undefined })
  registry.registerPlugin(plugin.pressPlugin, { source: 'test' })
  const tenant = await store.createTenant({ slug: 'shop', name: 'Shop', spec: { name: 'Shop', agents: [{ slug: 'a', name: 'A' }] } })
  await store.setTenantPlugin(tenant.id, 'shipping_quote', { enabled: true, settings: { base_fee: 4, per_kg: 1 } })

  const def = registry.get('shipping_quote')
  const run = args => def.tools[0].execute(args, registry.toolContext(def, { tenantId: tenant.id, agentSlug: 'a', spec: tenant.draft }))
  assert.equal((await run({ weight_kg: 3, zone: 'near' })).fee, 7, 'base_fee 4 + 3 kg x 1')
  assert.equal(await store.kvGet(tenant.id, 'shipping_quote', 'quotes'), 1)
  await run({ weight_kg: 1, zone: 'remote' })
  assert.equal(await store.kvGet(tenant.id, 'shipping_quote', 'quotes'), 2)

  // The same code under a definition that did not declare `storage` is refused by the core.
  const bare = { ...def, permissions: [] }
  await assert.rejects(def.tools[0].execute({ weight_kg: 1, zone: 'near' }, registry.toolContext(bare, { tenantId: tenant.id, agentSlug: 'a', spec: tenant.draft })), /storage/)
})
```

Run it:

```bash
node --test test/shipping_quote.test.mjs        # this file only
pnpm check && pnpm test                         # syntax, then the whole suite, architecture rules included
```

`pnpm test` creates the `press_test` database on the local Postgres if it is missing. A plugin that
imports another core module, writes SQL, calls a bare `fetch`, or names a tool without its prefix
fails `test/architecture.test.mjs` before it can be merged.

## 5. Turn it on and try it

For one client, name the plugin in the blueprint and give the agent the tool:

```yaml
spec:
  agents:
    - slug: sales
      name: Sales
      description: Prices, shipping and delivery.
      instructions: Answer from the knowledge base. For shipping costs, use shipping_quote_estimate.
      tier: small
      tools: [knowledge_search, shipping_quote_estimate]
  plugins:
    shipping_quote: { enabled: true, base_fee: 12, per_kg: 3 }
```

Or restart, open Studio, **Plugins**, switch it on, and add the tool to an agent. In the Studio
playground ask "how much to ship 2 kg to a far zone?". A tool call shows in the trace
(Observabilidade) with its result.

Only a blueprint under `blueprints/` is seeded, and only on an empty database. For an existing
client, import the YAML in Studio.

## What you used, and where to go next

| You used | Learn more |
|---|---|
| a tool with checked arguments | [plugins.md](../plugins.md#the-tool-context) |
| a permission | [plugins.md](../plugins.md#permissions) |
| a setting | [plugins.md](../plugins.md#settings) |
| the architecture test | [CONTRIBUTING.md](../../CONTRIBUTING.md#the-boundaries) |
| calling an API | [`examples/plugins/order_status`](../../examples/plugins/order_status/README.md) |
| a scheduled job | [scheduled-agent.md](scheduled-agent.md), [`examples/plugins/daily_digest`](../../examples/plugins/daily_digest/README.md) |
| evals for the tool | [evals.md](evals.md) |
| publishing it | [publishing-a-plugin.md](publishing-a-plugin.md) |
