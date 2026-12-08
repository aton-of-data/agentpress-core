# Writing a plugin

A plugin gives agents tools and changes behaviour around a turn. It is a folder with an
`index.js` that default-exports `definePressPlugin({...})`. Put it in `plugins/<id>/` (paid plugins: `ee/<id>/`) and
restart: the core loads every folder that does not start with `_`. A plugin that throws
at load time is skipped and logged ("recovery mode"); the platform keeps running.

Start from `plugins/_template/`, or let the generator copy it: `pnpm create:plugin <id> --name "X"`
(in a project made by the command line, `agentpress plugin <id>`: [cli.md](cli.md)). A step-by-step
tutorial is [extending/first-plugin.md](extending/first-plugin.md); complete examples are in
[`examples/plugins/`](../examples/plugins/README.md).

```js
import { definePressPlugin } from '../../packages/core/src/sdk.js'

export default definePressPlugin({
  id: 'loyalty',                    // [a-z0-9_]{2,40}, unique
  name: 'Programa de fidelidade',   // shown in Studio
  description: 'Consulta pontos do cliente.',
  version: '1.0.0',
  category: 'sales',
  permissions: ['network:api.loyalty.example', 'storage'],
  settings: [{ key: 'api_key', label: 'Chave da API', type: 'secret' }],
  tools: [{
    name: 'loyalty_points',
    description: 'Saldo de pontos de um cliente pelo telefone.',
    parameters: { phone: { type: 'string', description: 'Telefone com DDD' } },
    required: ['phone'],
    async execute({ phone }, ctx) {
      const r = await ctx.fetch(`https://api.loyalty.example/points?phone=${encodeURIComponent(phone)}`,
        { headers: { authorization: ctx.settings.api_key } })
      return r.ok ? r.json() : { error: `HTTP ${r.status}` }
    },
  }],
})
```

## Definition fields

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | `[a-z0-9_]{2,40}`, unique. Tool names start with it |
| `name`, `description`, `version` | yes | shown in Studio |
| `requires` | no | platform versions the plugin supports, such as `^1.0.0` or `>=1.0.0 <2.0.0`. On any other version the core skips the plugin and audits `plugin.incompatible`; the platform keeps running |
| `category` | no | grouping in Studio |
| `permissions` | no | the permissions below |
| `settings` | no | fields Studio shows |
| `tools` | no | `{ name, description, formerly?, parameters?, required?, execute }` |
| `specTools` | no | `(spec) => tools`: tools derived from a client's spec, for that client's agents only |
| `hooks` | no | `inbound`, `outbound`, `persona` (below) |
| `retriever` | no | a knowledge connector (below) |
| `connection` | no | an OAuth account a person connects with one click (below) |
| `feature` | no | a licence feature the plugin needs, such as `sso`. Without it in the key the plugin is off everywhere (below) |
| `signIn` | no | a Studio sign-in method, such as SSO (below) |
| `evals` | no | `(spec, { docs }) => scenarios` for a generated eval suite |
| `impliedBy` | no | `(spec) => boolean`: a blueprint with this spec turns the plugin on |
| `defaultEnabled` | no | on for a client that never set it |
| `inject` | no | extra Cordis services that `setup` needs, such as `webServer` |
| `setup` | no | `(ctx, config)`: raw Cordis access, for channel plugins |

## The tool context

`execute(args, ctx)` and hooks receive a context the core builds from its own roster.
The model cannot influence which client it describes.

| Field | What |
|---|---|
| `ctx.tenant` | `{ id, slug, name }` of the calling client |
| `ctx.spec` | the spec the agent runs on (published, or draft in the playground) |
| `ctx.settings` | your settings, merged: defaults ← global ← this client |
| `ctx.conversation` | `{ id, channel, externalId, contactName }` |
| `ctx.agentSlug` | which agent is calling |
| `ctx.kv.get/set` | key-value storage per client + plugin (needs `storage`). Both are async: `await` them |
| `ctx.fetch` | egress-checked fetch (needs `network:<host>` or `network:*`) |
| `ctx.press.searchKnowledge(q, k, opts?)` | async: this client's collections and connectors, narrowed to the calling agent's `sources` (`opts.sources` narrows further) |
| `ctx.press.addLead(lead)` | record a lead (needs `leads`) |
| `ctx.press.handoff(reason)` | pass the conversation to a human (needs `handoff`) |
| `ctx.t(source, vars)` | a fixed text for the visitor, in the client's language ([below](#text-for-the-visitor-ctxt)) |
| `ctx.accessToken()` | token of the account connected to this plugin (needs `connection`) |
| `ctx.signal` | aborts when the turn is cancelled |
| `ctx.log(msg, ...)` | log line tagged with plugin and client |

## Text for the visitor: `ctx.t`

`ctx.t('Texto em português', { name })` returns a fixed text in the language of the CLIENT (`spec.language`),
never the visitor's browser. The Portuguese text is the key; translations go in
`plugins/<id>/locales/en.json` and `es.json`. Use it only for texts the plugin itself writes for a visitor
(a greeting, an out-of-hours notice, a booking page). A text the client wrote (a setting they changed) is sent as
written: compare with the default and translate only the default. Outside a tool call, use `translator(locale)`
from the SDK. Model-facing texts (tool descriptions, instructions) stay in Portuguese. See [i18n.md](i18n.md).

## Permissions

Declare only what you use. Studio shows the list to whoever enables the plugin.

| Permission | Grants |
|---|---|
| `network:<host>` / `network:*` | `ctx.fetch` to that host / any host the policy allows |
| `storage` | `ctx.kv` |
| `leads` | `ctx.press.addLead` |
| `handoff` | `ctx.press.handoff` |
| `prompt:modify` | an `inbound` hook may rewrite the customer's text; a `persona` hook may add to the system prompt |
| `answer:modify` | an `outbound` hook may rewrite the final answer |

A hook that does something it did not declare is ignored and logged. Permissions guard
the SDK surface; plugin code is still trusted code (see [security.md](security.md)).

## Hooks

```js
hooks: {
  // Before routing. Return { text } to rewrite (needs prompt:modify) and/or
  // { reply } to answer with ZERO model calls. Every inbound hook runs; the
  // first reply wins, and the stored message is the rewritten one.
  inbound(text, ctx) {},
  // On the final answer. Return a string to replace it (needs answer:modify).
  // `turn.text` is the message being answered.
  outbound(text, ctx, turn) {},
  // Appended to the system prompt. Must be STABLE for a given client and agent:
  // it is part of the cached prefix, so changing it per turn costs money.
  persona({ tenant, spec, settings, agentSlug }) {},
}
```

A hook that throws is isolated: the turn continues as if it returned nothing, and the
failure is logged and audited (`plugin.hook_failed`).

## Settings

| `type` | Studio control | Stored as |
|---|---|---|
| `string`, `text` | input, textarea | string |
| `number` | number input | number (rejected if not finite) |
| `boolean` | checkbox | boolean |
| `select` | dropdown of `options` | one of `options` |
| `json` | textarea | parsed JSON |
| `secret` | password input, masked on read | string; never exported in blueprints |

`scope: 'global'` means only the platform admin sets it. A `secret` without
`scope: 'global'` is per client and does **not** inherit a value set globally.

## Connecting external tools: `connection`

**This is the standard.** When a plugin talks to an external tool that supports OAuth 2.0,
the person clicks **Conectar**, approves on the tool's own page and comes back connected.
Do not ask them to create and paste keys, and do not write OAuth code in the plugin.

```js
permissions: ['network:oauth2.example.com', 'network:api.example.com'],
connection: {
  label: 'Example',                       // the button says "Conectar Example"
  provider: 'example',                    // plugins of one provider share one OAuth app
  authorizeUrl: 'https://example.com/oauth/authorize',
  tokenUrl: 'https://oauth2.example.com/token',
  revokeUrl: 'https://oauth2.example.com/revoke',       // optional
  scopes: ['items.read'],                 // the least that works
  authorizeParams: { prompt: 'consent' }, // optional, whatever the provider needs for a refresh token
  setupUrl: 'https://example.com/developers/apps',      // where the OAuth app is created
  async account({ fetch, accessToken }) { /* return the account's e-mail or name */ },
},
// in a tool:
const token = await ctx.accessToken()     // always valid; throws a message a person can act on
```

The core does the rest, the same for every plugin:

- **Studio → Plugins** shows Conectar, the connected account, and Desconectar.
- The state is signed, lives 10 minutes and is bound to the person who clicked; PKCE is on.
- Tokens are stored per client, refreshed and revoked by the core. They are never sent to
  Studio, exported in a blueprint, or settable by a form, a blueprint or the assistant.

**Once per provider**, the platform admin creates an OAuth app at the tool and saves its
client ID and secret in **Configuração da rede → Plugins** (the page shows the redirect URL,
`PRESS_PUBLIC_URL/press/oauth/callback`), or sets `<PROVIDER>_CLIENT_ID` and
`<PROVIDER>_CLIENT_SECRET`. After that, every client connects with one click. A provider that
gives no refresh token is not supported yet.

Choose in this order:

1. `connection`, when the tool has OAuth.
2. A `secret` setting, only when it does not. Say in `help` exactly where to find the key.
3. An environment variable, only for the platform's own account.

Put a connection other plugins can use in a plugin of its own, as `google_calendar` does: it
exposes `ctx.press.calendar`, and `meetings` uses it when a client has connected one.

## Sign-in methods: `signIn`

A plugin can offer a way to sign in to Studio besides e-mail and password. The core owns everything
that keeps the flow safe: the signed state, PKCE, the nonce, a secret that binds the return to the
browser that started it, the user lookup and the session. The plugin only talks to the identity
provider. `ee/sso_oidc` is the example ([../ee/README.md](../ee/README.md)).

```js
signIn: {
  label: 'Example SSO',                                  // the button text: a string, or (settings) => string
  ready: settings => !!(settings.issuer && settings.client_id),
  async authorizeUrl({ settings, fetch, redirectUri, state, nonce, codeChallenge }) { /* return the provider's https URL */ },
  async identify({ settings, fetch, redirectUri, code, codeVerifier, nonce }) { /* return { email, name?, subject? } or throw */ },
},
```

- `settings` are the plugin's global settings (`scope: 'global'`). `fetch` goes through the egress
  check like `ctx.fetch`, so declare `network:<host>` permissions.
- `authorizeUrl` must return an `https://` URL that carries `state`, `nonce` and the S256
  `codeChallenge`.
- `identify` must return an e-mail the provider has verified, and must throw when it cannot verify
  it. The core then finds the user with that e-mail. Nobody is created: only people an
  administrator already added can sign in.
- The method is offered only when the plugin is licensed (below), not blocked or denied, and `ready`
  is true.
- The redirect URI is `<PRESS_PUBLIC_URL>/press/sso/callback`. `PRESS_PUBLIC_URL` and `PRESS_SECRET`
  must be set ([reference/configuration.md](reference/configuration.md)).
- Routes: `GET /press/v1/auth/sso`, `POST /press/v1/auth/sso/{pid}/start`,
  `POST /press/v1/auth/sso/finish` ([reference/http-api.md](reference/http-api.md#single-sign-on)).

## Paid plugins: `feature`

`feature` names a licence feature (`[a-z0-9_]{1,40}`), as in [editions.md](editions.md). A plugin
that sets it is off everywhere when the installation's key does not carry the feature, whatever a
client or the network settings say. The catalog shows `feature`, `licensed` and `signIn` for each
plugin. With no edition at all (tests, embedding) every plugin is licensed.

Paid plugins live in `ee/<id>/`, under a different licence, and follow the same rules as any
plugin ([../ee/README.md](../ee/README.md)). A plugin you write for yourself may use `feature` too,
but only a key signed by the vendor key can carry a feature.

## Knowledge connectors: `retriever`

A plugin with `retriever: { label, search(query, { k }, ctx) }` is a knowledge connector:
`knowledge_search` fans out to it for every agent whose `sources` include `plugin:<id>` (or
that has no `sources`). Return `[{ title, text, url?, score? }]`; throw on failure. See
[knowledge.md](knowledge.md#connectors).

`ctx.press.searchKnowledge(q, k)` is async and returns `{ hits, errors, searched }`.

## Renaming a tool: `formerly`

A published version is immutable and may name a tool for years. Rename with `formerly: ['old_name']` on the tool.
The core then translates the old name in agents' `tools`, in prompts and in saved eval suites. A policy that denies
the old name keeps denying the tool. One-word names are not rewritten inside prompts: they are also ordinary words.

## What a plugin adds to evals and blueprints

- `evals(spec, { docs })` returns scenarios for a generated suite, in the format of [evals.md](evals.md). One with
  the id of a core scenario replaces it.
- `impliedBy(spec)` returns true when a blueprint with this spec needs the plugin, even if it does not name it.

## Cards: `onCard`

`ctx.effect(() => ctx.press.registry.onCard('<your id>', { runNow, refuseMove, actions }))`. `actions` are what Studio
can ask for with `PUT /cards/:id { action }`; each returns the card's new `thread`.

## Tools derived from the spec

`specTools(spec)` returns tools built from the client's own spec (see `http_tools`).
They are registered on that client's agents only, never globally.

## Raw access: `setup(ctx)`

Channel plugins need routes and timers: declare `inject: ['webServer']` and use
`setup(ctx, config)`. Register everything inside `ctx.effect(() => ...)` so it is
disposed on reload. Outside a tool call use `pluginFetch(press, tenant, '<your id>')`: the same egress check as `ctx.fetch`.
`ctx.press.registerChannel(id, { sendHuman, style? })` lets Studio's inbox
deliver an attendant's reply through your channel. `style` (optional, up to 1000 characters) is the
line the agents get about how to write on that channel: length and formatting. See `plugins/channel_whatsapp`.

A channel receives public traffic of its own, so give it the same bounds as the web chat:

- `RateLimiter` (exported by the SDK) for per-sender and per-client limits;
- `ctx.press.tryAcquireTurn(tenantId)` before running turns. It returns a release
  function, or `undefined` when the platform is at its concurrency cap; answer `503`
  then, so the sender retries later. Every channel and the web chat share one cap.

## Checklist before opening a PR

- [ ] Imports only `sdk.js`, its own files and `node:` modules; another plugin is reached through `ctx.press` (see [architecture.md](architecture.md#boundaries)).
- [ ] Tool names prefixed with the plugin id (they share one global namespace).
- [ ] Tool descriptions written for the model: when to call it, what it returns.
- [ ] Every model-supplied number clamped (`clamp` from the SDK); strings length-capped.
- [ ] Errors returned as `{ error }`, not thrown, when the model can recover.
- [ ] Outbound calls through `ctx.fetch` with a timeout for slow APIs.
- [ ] A test in `test/` for any pure logic (see the calculator and PII tests).
- [ ] Minimal permissions; secrets typed `secret`.
- [ ] An external tool with OAuth uses `connection`, with the fewest scopes, not a pasted key.
