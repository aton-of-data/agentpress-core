# Tutorial 2: your first plugin

You will build `coupon_check`, a plugin with one tool. The tool tells a customer whether a discount
coupon is valid and how much it takes off. You will write the rules, the plugin, its translations and
a test, then turn it on for a client.

The commands on this page were run in a clean copy of the repository before they were written down.

Another walkthrough with a different plugin (`shipping_quote`, with a stored counter) is
[extending/first-plugin.md](../extending/first-plugin.md). The field reference is
[plugins.md](../plugins.md).

## What you will have at the end

- A plugin `coupon_check` in `plugins/coupon_check/` with one tool, `coupon_check_validate`.
- English and Spanish texts for Studio, and a test file that passes.
- The plugin turned on for a client called `shop`, which you can see in Studio.

## Before you start

- A working checkout: you finished [Tutorial 1](01-first-run.md), or at least ran `pnpm install`. Node
  `^22.19` or `>=24` and pnpm 12, as in Tutorial 1.
- Postgres with the `vector` extension running at `postgresql://press:press@localhost:5432`. The
  compose file starts it: `docker compose up -d postgres`.
- The test database `press_test`. Run `pnpm test` once before you start: it creates that database,
  enables `vector` in it and runs the whole suite. A direct `node --test` does not create it.
  Each test file then makes its own schema in `press_test` and drops it at the end.
- About twenty minutes.

## 1. Create the folder

```bash
pnpm create:plugin coupon_check --name "Coupon check"
```

The command copies `plugins/_template/index.js` to `plugins/coupon_check/index.js`. It prints, in
Portuguese, the name of the file it created and a hint to run the tests.

The id is `[a-z][a-z0-9_]`, 2 to 40 characters. It must not appear as a word in `packages/core/src`.
It is the prefix of every tool name, and renaming it later breaks every client that turned the plugin
on. The core loads every folder under `plugins/` whose name does not start with `_`. There is nothing
to register.

## 2. Write the rules in a plain file

Keep the logic apart from the SDK. A plain function is easy to test, and it cannot leak a secret.

Create `plugins/coupon_check/logic.js`:

```js
const CODE = /^[A-Z0-9]{3,20}$/

/**
 * Read the coupons a client typed in Studio: one `CODE=PERCENT` per line.
 * Lines that do not fit are skipped, so one typo does not break the rest.
 * @param {unknown} text
 * @returns {Map<string, number>}
 */
export function parseCoupons(text) {
  const coupons = new Map()
  for (const line of String(text ?? '').split('\n')) {
    const [code, percent] = line.split('=').map(s => s.trim())
    const n = Number(percent)
    if (CODE.test(code ?? '') && Number.isFinite(n) && n > 0 && n <= 100) coupons.set(code, n)
  }
  return coupons
}

/**
 * Check one coupon. The code comes from the model, so it is checked first.
 * @param {{ code?: unknown }} args
 * @param {{ coupons?: unknown }} settings
 */
export function checkCoupon(args, settings = {}) {
  const code = String(args?.code ?? '').trim().toUpperCase()
  if (!CODE.test(code)) return { error: 'code must be 3 to 20 letters or digits.' }
  const percent = parseCoupons(settings.coupons).get(code)
  return percent === undefined ? { code, valid: false } : { code, valid: true, percent_off: percent }
}
```

Everything a model sends is untrusted. The function checks the type and the shape. When the input is
bad it returns `{ error }` with a sentence the model can act on, so it can ask the customer again.

## 3. Write the plugin

Replace the whole content of `plugins/coupon_check/index.js`:

```js
import { definePressPlugin } from '../../packages/core/src/sdk.js'
import { checkCoupon } from './logic.js'

export default definePressPlugin({
  id: 'coupon_check',
  name: 'Verificar cupom',
  description: 'Diz ao cliente se um cupom de desconto vale e quanto abate.',
  version: '0.1.0',
  requires: '^1.0.0',
  category: 'sales',
  permissions: [],
  settings: [
    { key: 'coupons', label: 'Cupons', type: 'text', default: 'WELCOME10=10', help: 'Um por linha: CODIGO=PERCENTUAL.' },
  ],
  tools: [{
    name: 'coupon_check_validate',
    description: 'Check a discount coupon code. Call it when the customer gives a coupon code. It returns whether the code is valid and the percent off.',
    parameters: {
      code: { type: 'string', description: 'The coupon code the customer typed' },
    },
    required: ['code'],
    async execute(args, ctx) {
      return checkCoupon(args, ctx.settings)
    },
  }],
})
```

What each part does:

| Part | Why |
|---|---|
| `id` | The prefix of the tool name. `test/architecture.test.mjs` fails if a tool does not start with `coupon_check_`. |
| `name`, `description`, setting `label` and `help` | Shown in Studio, so they are in Portuguese, the source language of the platform. Step 4 adds English and Spanish. |
| `requires` | The platform versions this plugin supports. The core skips the plugin on any other version. |
| `permissions: []` | The plugin reads no storage and calls no network, so it declares nothing. Declare only what you use. |
| `settings` | A `text` field in Studio. It reaches the tool as `ctx.settings.coupons`: the default, then the platform's value, then the client's. |
| tool `description` | What the model reads. Say when to call the tool and what it returns. It is not translated. |
| `required` | The parameters the model must send. Check them in code anyway. |

## 4. Add the translations

Studio's texts are keys of the plugin's own catalog. The check that runs in `pnpm check` fails when a
text has no translation in `en` and `es`. Create two files.

`plugins/coupon_check/locales/en.json`:

```json
{
  "Verificar cupom": "Coupon check",
  "Diz ao cliente se um cupom de desconto vale e quanto abate.": "Tells the customer whether a discount coupon is valid and how much it takes off.",
  "Cupons": "Coupons",
  "Um por linha: CODIGO=PERCENTUAL.": "One per line: CODE=PERCENT."
}
```

`plugins/coupon_check/locales/es.json`:

```json
{
  "Verificar cupom": "Verificar cupón",
  "Diz ao cliente se um cupom de desconto vale e quanto abate.": "Dice al cliente si un cupón de descuento es válido y cuánto descuenta.",
  "Cupons": "Cupones",
  "Um por linha: CODIGO=PERCENTUAL.": "Uno por línea: CODIGO=PORCENTAJE."
}
```

If you write the plugin in English instead, Studio shows English to everyone and `pnpm check` lists
every text as untranslated. Choose one before you publish: [i18n.md](../i18n.md).

## 5. Write the test

Create `test/coupon_check.test.mjs`. It has two parts: the plain rules, which need nothing, and the
tool through the real plugin registry, which proves the settings layers. The second part needs Postgres.

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import plugin from '../plugins/coupon_check/index.js'
import { checkCoupon, parseCoupons } from '../plugins/coupon_check/logic.js'
import { fakeCtx, testStore } from './helpers.mjs'

test('parseCoupons: bad lines are skipped, good ones kept', () => {
  const coupons = parseCoupons('WELCOME10=10\nnot a coupon\nHALF=50\nFREE=0\nTOOBIG=101')
  assert.deepEqual([...coupons], [['WELCOME10', 10], ['HALF', 50]])
})

test('checkCoupon: valid, unknown, and input that is not a code', () => {
  const settings = { coupons: 'WELCOME10=10' }
  assert.deepEqual(checkCoupon({ code: ' welcome10 ' }, settings), { code: 'WELCOME10', valid: true, percent_off: 10 })
  assert.deepEqual(checkCoupon({ code: 'NOPE' }, settings), { code: 'NOPE', valid: false })
  for (const args of [{}, { code: 42 }, { code: '' }, { code: 'a b' }, { code: 'X'.repeat(21) }]) {
    assert.match(checkCoupon(args, settings).error, /must be/)
  }
})

test('the definition is valid and the tool carries the plugin id', () => {
  const def = plugin.pressPlugin
  assert.equal(def.id, 'coupon_check')
  assert.deepEqual(def.tools.map(t => t.name), ['coupon_check_validate'])
})

test('through the registry: the settings of the client decide', async t => {
  const { store, close } = await testStore()
  t.after(close)
  const registry = new PluginRegistry(fakeCtx(), store, { binding: () => undefined })
  registry.registerPlugin(plugin.pressPlugin, { source: 'test' })
  const tenant = await store.createTenant({ slug: 'shop', name: 'Shop', spec: { name: 'Shop', agents: [{ slug: 'a', name: 'A' }] } })
  await store.setTenantPlugin(tenant.id, 'coupon_check', { enabled: true, settings: { coupons: 'SPRING25=25' } })

  const def = registry.get('coupon_check')
  const run = args => def.tools[0].execute(args, registry.toolContext(def, { tenantId: tenant.id, agentSlug: 'a', spec: tenant.draft }))
  assert.equal((await run({ code: 'SPRING25' })).percent_off, 25)
  assert.equal((await run({ code: 'WELCOME10' })).valid, false, 'the client setting replaced the default')
})
```

`testStore()` creates a throwaway schema in the test database and `close()` drops it. The last test
registers the plugin, enables it for a client with its own coupons, and calls the tool the way the
core does. The default coupon `WELCOME10` is gone for that client, which shows that the client's
setting wins over the default.

## 6. Check it worked

Run your test:

```bash
EMBED_PROVIDER=off TEST_DATABASE_URL=postgresql://press:press@localhost:5432/press_test node --test test/coupon_check.test.mjs
```

Expected: four tests, each marked `ok`, then a summary with `# pass 4` and `# fail 0`.

Run the architecture rules. They read every plugin file:

```bash
EMBED_PROVIDER=off node --test test/architecture.test.mjs
```

Expected: `# fail 0`.

Run the syntax and translation checks:

```bash
pnpm check
```

Expected: one line for `en` and one for `es`, each with `0 sem tradução`, and exit code 0. The text
is Portuguese: *sem tradução* means "without a translation".

Before you open a pull request, run the whole suite. It needs the same Postgres and no model key:

```bash
pnpm check && pnpm test
```

## 7. Turn it on for a client

The core loads plugins when it starts. If the platform from Tutorial 1 is still running, stop it
with Ctrl+C and start it again:

```bash
pnpm offline
```

In Studio, open *Plugins* in the global configuration. `Verificar cupom` (or `Coupon check` if you
chose English) should be in the list, with its id `coupon_check@0.1.0`. The picture shows the same
screen with the plugins that ship with the platform. A plugin that needs a paid feature has an
*Enterprise* tag, like the one in the picture. Yours has none.

![The plugins of the network in Studio](../images/studio/en/global-plugins.webp)

Now turn it on for a client with a blueprint. Create `blueprints/shop.yaml`:

```yaml
format: 1
slug: shop
spec:
  name: Shop
  language: en
  persona: You are the assistant of a small online shop. Be brief and friendly.
  agents:
    - slug: sales
      name: Sales
      description: Prices, coupons and orders.
      instructions: When the customer gives a coupon code, check it with coupon_check_validate.
      tier: small
      tools: [coupon_check_validate]
  plugins:
    coupon_check:
      enabled: true
      coupons: |
        WELCOME10=10
        SPRING25=25
```

A file in `blueprints/` seeds only an empty database. Your database already has the `starter`
client, so import the file instead. In Studio, on the overview, click *Importar blueprint* (Import
blueprint) and paste the YAML. Or use the API. These commands assume the e-mail and password from
Tutorial 1:

![The Import blueprint window in Studio](../images/studio/en/import-blueprint.webp)

```bash
BASE=http://127.0.0.1:8787
TOKEN=$(curl -s -X POST $BASE/press/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"admin@example.com","password":"change-me-please-1"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')
node -e 'console.log(JSON.stringify({yaml: require("fs").readFileSync("blueprints/shop.yaml","utf8")}))' \
  | curl -s -X POST $BASE/press/api/tenants/import -H "authorization: Bearer $TOKEN" \
    -H 'content-type: application/json' --data-binary @-
```

The answer is the client as JSON, with `"slug":"shop"` and `"chatUrl"` ending in `/c/shop`. The import
creates the client and publishes version 1.

Check the plugin for that client:

```bash
curl -s -H "authorization: Bearer $TOKEN" $BASE/press/api/tenants/shop \
  | node -pe 'JSON.stringify(JSON.parse(require("fs").readFileSync(0,"utf8")).plugins.filter(p => p.id === "coupon_check").map(p => ({ id: p.id, enabled: p.enabled, settings: p.settings })))'
```

Expected: `enabled` is `true` and `settings.coupons` holds the two lines you wrote.

## 8. See the tool work

In offline mode no model runs, so no tool is called. The chat at `http://127.0.0.1:8787/c/shop` answers
from the knowledge base only. To watch the tool run:

1. Set one provider key in `.env` and start with `pnpm dev` ([Tutorial 1](01-first-run.md), step 8).
2. In Studio, open the `shop` client and its *Testar* (test) tab.
3. Ask: `I have the coupon SPRING25. How much is the discount?`

The trace in *Observabilidade* shows the call to `coupon_check_validate` with its arguments and the
result `{"code":"SPRING25","valid":true,"percent_off":25}`. The model decides when to call a tool, so a
weak model may skip it. The agent's instructions tell it to call the tool when a code is given.

## What you learned

- A plugin is a folder with an `index.js` that default-exports `definePressPlugin({...})`.
- The only core module a plugin imports is `sdk.js`. The architecture test enforces it.
- Tool input is untrusted, so the rules check it and return `{ error }` when it is bad.
- A client's setting beats the default, and a test through the registry proves it.
- A blueprint turns a plugin on per client. Studio does the same under *Plugins*.

## If something goes wrong

| Symptom | Cause and fix |
|---|---|
| `ECONNREFUSED` in the test | Postgres is not running. `docker compose up -d postgres`, or set `TEST_DATABASE_URL`. |
| An error that says the database `press_test` does not exist | Run `pnpm test` once. It creates the database. |
| `extension "vector" is not available` | The Postgres has no pgvector. Use the compose image `pgvector/pgvector`. |
| `o id coupon_check já aparece em packages/core/src/<file>: escolha outro` | The core must not name a plugin. Pick another id. |
| `plugins/coupon_check já existe` | You ran it twice. Delete the folder or choose another id. |
| `pnpm check` lists texts without translation | A Studio text in `index.js` is missing from `locales/en.json` or `locales/es.json`. Copy the text exactly, key and all. |
| Architecture test: tool name must start with the plugin id | Rename the tool to `<id>_<verb>`. Keep the old name in `formerly: ['old_name']` if it was published. |
| Architecture test: a plugin imports a core module | Import only `../../packages/core/src/sdk.js`, your own files and `node:` modules. |
| The plugin is not in Studio | The core loads plugins at start. Restart it, then read the log: a plugin that throws on load is logged as `press: plugin coupon_check failed to load: ...`, and one for another platform version as `press: plugin coupon_check skipped: ...`. |
| The import says an unknown key | The importer refuses keys it does not know, and tells you the path. Check the spelling against [blueprints.md](../blueprints.md). |
| The agent never calls the tool | Add the tool name to the agent's `tools` list, and say when to use it in `instructions`. Offline mode calls no tools. |

## Next steps

- [Tutorial 3: your first blueprint](03-first-blueprint.md)
- Call an API from a plugin with `ctx.fetch` and a `network:` permission:
  [extending/first-plugin.md](../extending/first-plugin.md) and [`examples/plugins/order_status`](../../examples/plugins/order_status/README.md)
- Evals for the tool: [extending/evals.md](../extending/evals.md)
- Share it: [extending/publishing-a-plugin.md](../extending/publishing-a-plugin.md)
- The SDK reference: [plugins.md](../plugins.md)
