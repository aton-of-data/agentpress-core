# An external account: connect a person's tool with OAuth

When an agent must act in a person's own account (their calendar, task list or mailbox), do not
ask them to paste a key. Declare a `connection`. The person clicks **Conectar** in
Studio, approves on the tool's own page and comes back connected. The core does the OAuth 2.0
work, the same for every plugin. The reference is `plugins/google_calendar`.

Choose in this order:

1. `connection`, when the tool supports OAuth 2.0.
2. A `secret` setting, only when it does not. Say in `help` where to find the key.
3. An environment variable, only for the platform's own account.

## What the core does for you

| Step | Behaviour |
|---|---|
| Start | Studio asks for the provider's URL. The `state` is signed, lives 10 minutes and carries the person's id. PKCE (S256) is on. |
| Return | The provider redirects to `PRESS_PUBLIC_URL/press/oauth/callback`, which only hands `code` and `state` to Studio. |
| Finish | Studio posts them back as the same signed-in person. A link forwarded to someone else cannot attach their account to your client. |
| Store | The refresh token is saved per client and plugin. It never goes to Studio, a blueprint export, a form or the assistant. |
| Use | `await ctx.accessToken()` returns a valid access token, refreshing it when needed, and throws a message a person can act on. |
| Leave | **Desconectar** deletes the token here and calls `revokeUrl` when there is one. |

Limits: a provider that returns no refresh token is not supported yet. Each of the `scopes` must
be granted, or the connection is refused with a message that tells the person to tick them all.

## The plugin

A fictional provider, `tasks.example.com`:

```js
// file: plugins/tasks_app/index.js
import { definePressPlugin } from '../../packages/core/src/sdk.js'

export default definePressPlugin({
  id: 'tasks_app',
  name: 'Tasks app',
  description: 'Lets the agent read the open tasks of the account a person connected.',
  version: '0.1.0',
  category: 'integrations',
  // Every host the plugin calls needs a permission, the token endpoint included.
  permissions: ['network:tasks.example.com', 'network:auth.tasks.example.com'],
  connection: {
    label: 'Tasks app',                                      // the button: "Conectar Tasks app"
    provider: 'tasks',                                       // plugins of one provider share one OAuth app
    authorizeUrl: 'https://auth.tasks.example.com/authorize',
    tokenUrl: 'https://auth.tasks.example.com/token',
    revokeUrl: 'https://auth.tasks.example.com/revoke',     // optional
    scopes: ['tasks.read'],                                  // the least that works
    authorizeParams: { access_type: 'offline' },             // whatever the provider needs for a refresh token
    setupUrl: 'https://tasks.example.com/developers',        // where the platform admin creates the OAuth app
    async account({ fetch: call, accessToken }) {            // shown in Studio as the connected account
      const res = await call('https://tasks.example.com/api/me', { headers: { authorization: `Bearer ${accessToken}` } })
      return res.ok ? String((await res.json()).email ?? '') : ''
    },
  },
  tools: [{
    name: 'tasks_app_open',
    description: 'List the open tasks of the connected account, newest first. Call it when the person asks what is pending.',
    parameters: {},
    async execute(_args, ctx) {
      let token
      try { token = await ctx.accessToken() } catch (e) { return { error: e.message } }   // "not connected": say it, do not guess
      const res = await ctx.fetch('https://tasks.example.com/api/tasks?status=open&limit=10', { headers: { authorization: `Bearer ${token}` }, signal: ctx.signal })
      if (!res.ok) return { error: `The tasks app answered HTTP ${res.status}.` }
      const body = await res.json()
      return { tasks: (Array.isArray(body.tasks) ? body.tasks : []).slice(0, 10).map(t => ({ title: String(t.title ?? '').slice(0, 120), due: String(t.due ?? '').slice(0, 10) })) }
    },
  }],
})
```

The `fetch` that `account` receives is the egress-checked one. Rename it, as above: the architecture
test refuses any bare `fetch(` call in a plugin, even a parameter that shadows the global.

`definePressPlugin` checks the `connection` at load: `label`, `provider`, `authorizeUrl`,
`tokenUrl` are required, the URLs must be `https://`, `provider` matches `[a-z0-9_]+`, and `scopes`
cannot be empty. A malformed one fails at load, not at the first customer. The core also adds
four fields to the plugin's settings (`oauth_client_id`, `oauth_client_secret`, and the managed
`oauth_refresh_token` and `oauth_account`). Do not declare them yourself.

## One-time setup by the platform admin

1. Create an OAuth app at the provider. The redirect URL is `PRESS_PUBLIC_URL/press/oauth/callback`
   (Studio shows it). Request only the `scopes` above.
2. Save the client ID and secret in **Configuração da rede → Plugins → Tasks app**, or set
   `TASKS_CLIENT_ID` and `TASKS_CLIENT_SECRET` (the provider name, upper-case) in the environment.
3. Every client then connects with one click. Another plugin of the same `provider` reuses the app.

The token request sends the client secret in the POST body (`client_secret_post`) and expects JSON
with `access_token` and `refresh_token`. A provider that wants HTTP Basic client authentication does
not work yet.

## Test it

The tool with a stand-in context needs nothing. The refresh path runs the real
`connectionToken` against a store and a fake token endpoint (Postgres, no network).

```js
// file: test/tasks_app.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectionToken } from '../packages/core/src/sdk.js'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import plugin from '../plugins/tasks_app/index.js'
import { fakeCtx, testStore } from './helpers.mjs'

const tool = plugin.pressPlugin.tools[0]
const json = (status, body) => ({ ok: status < 400, status, json: async () => body })

test('the connection is declared with the least scope and every host has a permission', () => {
  const { connection, permissions } = plugin.pressPlugin
  assert.deepEqual(connection.scopes, ['tasks.read'])
  for (const url of [connection.authorizeUrl, connection.tokenUrl, connection.revokeUrl]) assert.ok(permissions.includes(`network:${new URL(url).host}`), url)
})

test('the tool says so when nobody connected an account', async () => {
  const out = await tool.execute({}, { accessToken: async () => { throw new Error('Tasks app is not connected for this client') }, fetch: async () => { throw new Error('unreachable') } })
  assert.match(out.error, /not connected/)
})

test('the tool passes the token and keeps only the fields it lists', async () => {
  const seen = []
  const out = await tool.execute({}, {
    accessToken: async () => 'tok',
    fetch: async (url, init) => { seen.push([url, init.headers.authorization]); return json(200, { tasks: [{ title: 'Pay rent', due: '2026-12-05T00:00:00Z', secret: 'x' }] }) },
  })
  assert.deepEqual(out, { tasks: [{ title: 'Pay rent', due: '2026-12-05' }] })
  assert.deepEqual(seen[0], ['https://tasks.example.com/api/tasks?status=open&limit=10', 'Bearer tok'])
})

test('the core refreshes the access token from the stored refresh token', async t => {
  const { store, close } = await testStore()
  t.after(close)
  process.env.TASKS_CLIENT_ID = 'cid'
  process.env.TASKS_CLIENT_SECRET = 'shh'
  t.after(() => { delete process.env.TASKS_CLIENT_ID; delete process.env.TASKS_CLIENT_SECRET })
  const registry = new PluginRegistry(fakeCtx(), store, { binding: () => undefined })
  registry.registerPlugin(plugin.pressPlugin, { source: 'test' })
  const tenant = await store.createTenant({ slug: 'shop', name: 'Shop', spec: { name: 'Shop', agents: [{ slug: 'a', name: 'A' }] } })
  await store.setTenantPlugin(tenant.id, 'tasks_app', { enabled: true, settings: { oauth_refresh_token: 'refresh-1' } })

  const calls = []
  const fetchFn = async (url, init) => { calls.push([url, Object.fromEntries(new URLSearchParams(init.body))]); return json(200, { access_token: 'access-1', expires_in: 3600 }) }
  assert.equal(await connectionToken(registry, tenant, 'tasks_app', { fetchFn }), 'access-1')
  assert.equal(calls[0][0], 'https://auth.tasks.example.com/token')
  assert.deepEqual([calls[0][1].grant_type, calls[0][1].refresh_token, calls[0][1].client_id], ['refresh_token', 'refresh-1', 'cid'])
  assert.equal(await connectionToken(registry, tenant, 'tasks_app', { fetchFn }), 'access-1')
  assert.equal(calls.length, 1, 'a valid access token is cached')
})
```

## Review checklist

- [ ] The fewest `scopes` that work. A tool that only reads asks for a read scope.
- [ ] A `network:` permission for the token host, the revoke host and every API host.
- [ ] The tool returns `{ error }` when `ctx.accessToken()` throws, with the text the core gave it.
- [ ] Only the fields the agent needs leave the tool. The rest of the provider's answer stays here.
- [ ] A service other plugins can use (a calendar, a mailbox) lives in a plugin of its own and is
      offered through a service on `ctx.press`, as `google_calendar` does with `ctx.press.calendar`.
      A plugin never reads another plugin's token ([CONTRIBUTING.md](../../CONTRIBUTING.md#the-boundaries)).
