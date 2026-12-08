# Stability: what you can rely on

Version 1.0.0. This page lists what a product built on AgentPress Core may depend on, the rules
for changing it, and the limits the platform has today. Everything not listed as stable is
internal and can change in any release.

## Versions

AgentPress follows [Semantic Versioning](https://semver.org/):

| Change | Version part | Examples |
|---|---|---|
| Fix, docs, internal refactor, new optional behaviour that breaks nothing | PATCH | a bug fix, a clearer error message |
| New SDK export, new optional field, new permission, new blueprint key, new route, new SSE event type | MINOR | `definePressPlugin` gains `specTools` |
| Removed or renamed stable item, changed meaning, changed shape | MAJOR | a removed SDK export, a changed permission meaning, a removed route |

The blueprint `format` number changes only in a MAJOR version.

The database schema version is tracked, and a platform refuses to start on a schema newer than it knows, so downgrades are refused.

Upgrade the core before you use a blueprint that uses a newer key. The importer refuses unknown
top-level, spec and agent keys, so an older core rejects it.

## Stable surface

### SDK: `packages/core/src/sdk.js`

The only module a plugin imports. Stable exports:

| Group | Exports |
|---|---|
| Plugin | `definePressPlugin`, `clamp`, `pluginFetch`, `RateLimiter` |
| Spec and security | `hasPlaceholderInOrigin`, `scrubSecrets`, `KNOWLEDGE_TOOL`, `ATTACKS` |
| Connections | `connectionToken` |
| Connectors | `googleAccessToken`, `googleAccount`, `googleJson`, `signAwsRequest`, `getPath`, `asText` |
| E-mail | `renderEmail`, `EMAIL_TEMPLATES`, `emailPalette` |
| Board | `batchOf`, `offerBatch`, `standingCard`, `taskCard` |
| Contacts and text | `normalizeEmail`, `normalizePhone`, `plainText`, `fold`, `searchTerms` |
| Time | `utcStamp` |
| Product | `PRODUCT`, `isHome` (identity from `config/product.yaml`) |

### Plugin definition

`definePressPlugin({...})` accepts these fields. A malformed definition fails at load time.

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | `[a-z0-9_]{2,40}`, unique |
| `name`, `description`, `version` | yes | shown in Studio |
| `requires` | no | platform version range, `^1.0.0` or `>=1.0.0 <2.0.0` (comparators `>=`, `>`, `<=`, `<`, `=`, `^`; no `\|\|`). An unsatisfied plugin is skipped and audited as `plugin.incompatible` |
| `category` | no | grouping in Studio |
| `permissions` | no | see below |
| `settings` | no | fields Studio shows; types below |
| `tools` | no | `{ name, description, formerly?, parameters?, required?, execute(args, ctx) }` |
| `specTools` | no | `(spec) => tools`, tools derived from a client's spec |
| `hooks` | no | `inbound`, `outbound`, `persona` |
| `retriever` | no | `{ label, description?, search(query, { k }, ctx) }`: a knowledge connector |
| `connection` | no | an OAuth account a person connects with one click |
| `evals` | no | `(spec, { docs }) => scenarios` |
| `impliedBy` | no | `(spec) => boolean`: the blueprint turns the plugin on |
| `defaultEnabled` | no | enabled for a client that never set it |
| `inject` | no | extra Cordis services for `setup` |
| `setup` | no | `(ctx, config)`: raw Cordis access for channel plugins |

Tool names are global. A tool name starts with the plugin id ([architecture.md](architecture.md#boundaries)).

**Permissions**: `network:<host>`, `network:*`, `storage`, `leads`, `handoff`, `prompt:modify`,
`answer:modify`. A hook that uses a permission it did not declare is ignored and logged.

**Settings types**: `string`, `text`, `number`, `boolean`, `select`, `json`, `secret`. Scope `tenant`
(default) or `global`.

**Hooks**: `inbound(text, ctx)` may return `{ reply }` (no model call) or `{ text }` (needs
`prompt:modify`). `outbound(text, ctx, { text })` may return a string (needs `answer:modify`). `persona(ctx)`
returns static text (needs `prompt:modify`).

**Tool context** (`execute` and hooks): `tenant`, `spec`, `settings`, `conversation`, `agentSlug`,
`kv`, `fetch`, `press` (`searchKnowledge`, `addLead`, `handoff`), `accessToken()`, `signal`, `log`.
Field list with descriptions: [plugins.md](plugins.md#the-tool-context).

### Renaming: `formerly`

A tool's `formerly: ['old_name']` keeps the old name working in published versions, agent tool lists,
prompts, policies and saved eval suites. Remove an old name only in a MAJOR version.

### Blueprint format 1

A blueprint is YAML with `format: 1` at the top. A missing `format` means 1. Export writes it.

| Level | Keys |
|---|---|
| top | `format`, `slug`, `managed`, `version`, `evals_file`, `policy`, `collections`, `spec`, `knowledge`, `evals` |
| `spec` | `name`, `language`, `persona`, `agents`, `skills`, `tools`, `theme`, `channels`, `plugins`, `rules` |
| `agents[]` | `slug`, `name`, `description`, `instructions`, `tier`, `tools`, `max_steps`, `max_tokens`, `sources` |

Import is strict: an unknown key at the top level, in `spec` or in an agent is refused.

**Retired keys**, refused on import and dropped from drafts:

| Key | Use instead |
|---|---|
| `spec.policy` | the platform policy, or the client policy (`policy:` at the top level) |
| `spec.director` | the `director` plugin with `plays` ([product.md](product.md#closed-answers-the-director-plugin)) |
| `agents[].knowledge` | `agents[].sources` |
| `agents[].temperature` | nothing; model settings come from the platform policy |
| `theme.show_trace` | nothing; traces are in Studio → Observabilidade |

Full field reference: [blueprints.md](blueprints.md).

### Public chat API: `/press/v1`

Used by the white-label chat (`/c/<slug>`). It needs no sign-in: a visitor's thread is protected by the
visitor id. It allows any origin and carries no credentials.

| Route | Request | Response |
|---|---|---|
| `GET /press/v1/site/:slug?visitor=` | a visitor id | `{ slug, name, language, theme, agents, skills, status }` |
| `GET /press/v1/history?site=&visitor=` | a visitor id | `{ status, messages }`. Never creates a conversation |
| `POST /press/v1/chat` | `{ site, visitor, text, skill? }` | Server-sent events (below) |

- `visitor`: 16 to 64 characters from `A-Z a-z 0-9 _ -`. It is the only credential of a visitor's thread.
- `text`: cut at 4000 characters. An empty text is `400`.
- Status codes: `404` (unknown client, or web channel off), `400` (bad input), `429` (rate limit,
  with `retry-after`), `503` (too many conversations at once, with `retry-after`).

Events on `/chat`: `delta` `{ text }`, `tool` `{ name }`, `agent` `{ agent, name, model }`,
`transfer` `{ from, to }`, `failover` `{ from, to }`, `handoff-active`, and a final `done`
`{ runId, status, reply, agent, route, usage, latencyMs, version, track }`.
New event types can appear in a MINOR version. A client ignores the types it does not know.

### Generators and commands

| Command | Stable |
|---|---|
| `pnpm create:product <dir> --name "X" --slug x` | yes |
| `pnpm create:plugin <id> --name "X"` | yes |
| `pnpm dev`, `pnpm start`, `pnpm test`, `pnpm check`, `pnpm eval`, `pnpm eval:generate`, `pnpm providers`, `pnpm dump-config`, `pnpm build:vercel` | yes |

The scripts keep their names within a MAJOR version. Their output may change.

### Configuration

- Environment variables that appear in [`.env.example`](../.env.example) are stable.
  Other `PRESS_*` variables are internal unless another page in `docs/` names them.
- `config/product.yaml` keys: `name`, `home`, `service`, `language`.
- `press-core` config keys in `profiles/press/cordis.patch.yml` (see [deployment.md](deployment.md#tuning)).
- `config/providers.yaml`: provider and model entries.
- Eval suite YAML keys: [evals.md](evals.md). New keys can appear in a MINOR version.

### Health and kill switch

`GET /press/health` returns `ok`, `db`, `store`, `knowledge`, `killSwitch`, `llmMode`,
`liveSessions`, `turnsInFlight` and `cacheSync`. `touch KILL` stops every turn (see
[deployment.md](deployment.md#health-and-the-kill-switch)).

## Internal

These can change in any release, without a CHANGELOG entry beyond the release note:

- Modules in `packages/core/src` other than `sdk.js` and `product.js`. This includes `runtime.js`,
  `pgstore.js`, `releases.js`, `guard.js`, `http.js` and the other core modules.
- The Studio admin API under `/press/api/*`. Studio uses it, and it is not a public API.
- Postgres table and column names (`press_*`). Read-only queries against `press_telemetry` are
  documented in [observability.md](observability.md#shipping-it-elsewhere); a change to that
  table is announced.
- Studio markup and styles, and the chat page's internal files.
- Routing scores, prompt wording of the platform, and the default prices and budgets.
- The plugin folders shipped in `plugins/`. They are examples and platform code, not an API.
  Their tools are stable only as far as the CHANGELOG says so.
- `test/` and `bench/`.

## How a breaking change is announced

1. The change is written in [CHANGELOG.md](../CHANGELOG.md) under **Changed** or **Removed**, with
   the prefix **Breaking:**.
2. The release has an **Upgrading** section that says what to edit and how. The validator message
   names the retired key.
3. Where a replacement exists, the old name keeps working through `formerly`, or the old key is
   refused with a message that names its replacement.
4. A deprecation is marked in the CHANGELOG and in the page that documents it. The removal waits for
   the next MAJOR version.

## Known limits

Taken from [architecture.md](architecture.md) and [security.md](security.md). They hold for 1.0.0.

| Area | Limit |
|---|---|
| Plugins | Plugin code is trusted code in the same process. There is no process isolation. Review a plugin's source before you enable it ([security.md](security.md#plugins-are-trusted-code)). |
| Scaling | The session roster, conversation locks, rate limits and the WhatsApp dedupe set live in each process. Route each client to one replica, and repeat rate limits at the edge. |
| Vercel | Locks and rate limits are per instance. There is no `KILL` file there. |
| Tokens | API tokens do not expire. Rotate them in Studio → Usuários. |
| Audit | The audit and telemetry hash chains have no key. Someone who can write to the database can rebuild them. Ship the logs off the host if you need them to stand up against that. |
| Telemetry | If Postgres is down, telemetry is buffered in a bounded buffer and written when Postgres returns. A long outage can lose telemetry rows. |
| Privacy | There is no per-person export or erase endpoint. Per-person deletion is an SQL operation ([deployment.md](deployment.md#erasing-one-persons-data)). |
| Harness | `@deepseek-ai/dsh` is a developer preview. The version is pinned in `package.json`. |
| Embeddings | The built-in model downloads about 130 MB on first start. |
| Multisite | Network plugin modes, locked settings and network rules exist. The rest of [multisite.md](multisite.md), such as knowledge shared between clients, is a proposal. |
| Language | Portuguese is the source language of Studio, chat and model prompts. English and Spanish come from catalogs ([i18n.md](i18n.md)). Docs are in English. |
| Compliance | The platform makes no compliance claim. Legal duties (LGPD, GDPR) belong to the operator. |
| Licence | Apache License 2.0 ([LICENSE](../LICENSE)). |
