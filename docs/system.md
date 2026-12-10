# System

One installation serves every client. This page is the map of the running process, the production artifact, and how a client is added. Module behavior is in [architecture.md](architecture.md). The operator checklist is in [deployment.md](deployment.md).

## Processes

```mermaid
flowchart LR
  visitor[Browser]
  cdn[CDN static]
  fn[press-host function]
  dsh["dsh --profile press"]
  pg[(Postgres)]
  llm[Provider APIs]

  visitor --> cdn
  visitor --> fn
  fn --> dsh
  dsh --> pg
  dsh --> llm
```

One Node process is the host: `dsh --profile press`. `profiles/press/cordis.patch.yml` mounts the web server and `press-core` (`packages/core/src/index.js`). Shell, filesystem, web, skills, and subagent rows are disabled in that profile, so a session cannot reach them. Customer agents are created in code, one dsh session per conversation, agent, and spec version.

On Vercel the function (`scripts/vercel/handler.mjs`) starts that process once per warm instance and proxies every request, including SSE. `PRESS_DEMO` and `PRESS_AUTH_DISABLED` are removed from the child environment. Durable state is Postgres. The instance keeps the cache and the live sessions.

The same host runs as a long-lived process (`pnpm start`, or the systemd unit in [deployment.md](deployment.md)). Same code, same database contract.

## Request path

```mermaid
flowchart TB
  req[HTTP request] --> http[http.js]
  http --> api["/press/api"]
  http --> pub["/press/v1 and /c/slug"]
  http --> wh["/press/channels/whatsapp"]
  pub --> turn[TurnRuntime.runTurn]
  wh --> turn
  turn --> hooks[Inbound hooks]
  turn --> route[Lexical sticky route]
  turn --> rel[assignRelease]
  route --> agent[dsh session]
  agent --> guard[guard.js]
  guard --> plug[plugins.js executeFor]
  plug --> store["pgstore with tenant_id"]
```

`http.js` is the HTTP entry: authentication, RBAC, rate limits, CSP, static files. The tenant id comes from the slug, the webhook path, or the signed-in membership. It is stored on the session roster. A tool argument from the model is never a tenant id.

`TurnRuntime.runTurn` (`runtime.js`):

1. Inbound plugin hooks. A hook may answer with zero model calls.
2. Lexical sticky routing. Zero model calls. The same visitor stays on the same agent unless another agent matches clearly higher.
3. `assignRelease` (`releases.js`) picks the spec. The visitor key is `tenantId|channel:externalId`, hashed to a bucket 0–99. Alpha takes the low end of the rollout, beta the high end, and the rest stays on the published stable version.
4. The dsh agent, with `ctx.tools.restrict` so the model only sees its tools.
5. `guard.js` checks every tool call against the roster. `plugins.js` `executeFor` checks the plugin again, then calls it with `ctx.tenant` from the roster. `ctx.fetch` checks egress.

The `director` plugin is an optional pass of fixed answers, with plays in the blueprint. It makes no model call. `offline.js` answers from the knowledge base when no provider key is set.

## Modules

| Area | Path | Role |
|---|---|---|
| Host | `profiles/press/cordis.patch.yml`, `packages/core/src/index.js` | Composition, boot, plugin load, blueprint seed, managed sync |
| Product | `config/product.yaml`, `product.js` | Product identity: `name`, `home`, `service`, `language` |
| HTTP | `http.js`, `limits.js` | Routes, sessions, RBAC, CSP, rate limit, concurrency gate |
| Turn | `runtime.js`, `releases.js`, `offline.js`, `guard.js` | One turn, rollout bucket, tool denial, offline answers |
| Plugins | `plugins.js`, `sdk.js`, `plugins/*/index.js` | Registry, settings layers, egress. A plugin imports only `sdk.js` |
| Policy | `policy.js` | Roles, and `effectivePolicy` (local can only narrow global) |
| Store | `pgstore.js`, `db.js` | One Postgres pool, tenant cache, `LISTEN`/`NOTIFY` on `press_cache` |
| Knowledge | `knowledge.js`, `pgvector.js`, `embeddings.js`, `ingest.js`, `connectors.js`, `assistant.js` | Collections, hybrid search, connector auth, Studio RAG assistant |
| Identity | `password.js`, `tokens.js` | Passwords and bearer tokens |
| Publish | `blueprints.js`, `evals.js` | YAML import, managed sync, eval runs |
| Surface | `brand.js`, `memory.js`, `telemetry.js`, `telemetry-pg.js`, `telemetry-http.js`, `telemetry-host.js` | Brand import, conversation memory, telemetry |
| UI | `apps/studio`, `apps/web` | Studio, public chat. A product may add `apps/site`, a static site served at `/` |
| Models | `config/providers.yaml`, `providers.cjs` | Catalog. A provider is on when its `apiKeyEnv` is set |

Boot order in `index.js`: admin bootstrap, load every `plugins/<id>/index.js` whose folder name does not start with `_`, seed `blueprints/*.yaml` when the tenant table is empty (skipping `managed: true`), then `syncManagedBlueprints` on every boot.

Plugin folders loaded today: `greeting`, `business_hours`, `datetime`, `calculator`, `pii_redact`, `content_guard`, `knowledge`, `pinecone`, `openai_vector_store`, `elasticsearch`, `vertex_ai_search`, `azure_ai_search`, `bedrock_knowledge_base`, `rag_http`, `lead_capture`, `human_handoff`, `channel_whatsapp`, `http_tools`, `observability`, `demo_business_api`, `kanban`, `meetings`, `google_calendar`, `tenders`, `prospecting` (see [scouts.md](scouts.md)), and `director` (closed answers, see [product.md](product.md#closed-answers-the-director-plugin)). `plugins/_template` is the starter and is not loaded.

## Data

```mermaid
flowchart LR
  subgraph proc [Process memory]
    roster[Session roster]
    locks[Conversation locks]
    rate[Rate limits]
    dedupe[WhatsApp dedupe]
    cache[Tenant and plugin cache]
  end
  subgraph db [Postgres]
    tenants[press_tenants]
    versions[press_tenant_versions]
    people[users and memberships]
    plugins[plugin rows and kv]
    talk[conversations messages runs leads]
    kb[press_kb collections and vectors]
    audit[press_audit_log]
  end
  cache -->|NOTIFY press_cache| db
```

Every client row carries `tenant_id`. Knowledge queries filter on it inside SQL. Settings, tenants, rollouts, and plugin rows are cached in the process. A cached write emits `NOTIFY press_cache`. Other replicas `LISTEN` on a direct connection: `PRESS_LISTEN_URL`, or `DATABASE_URL_UNPOOLED` / `POSTGRES_URL_NON_POOLING` when the app URL is pooled. A full resync also runs every `PRESS_CACHE_RESYNC_MS` (5 minutes). `/press/health` reports `cacheSync`.

Still per process: the session roster, per-conversation locks, rate limits, and the WhatsApp dedupe set.

## Schema and migrations

The schema has a version. `press_schema_migrations` holds one row per applied migration (`version`, `name`, `applied_at`, `platform_version`). `packages/core/src/migrations.js` lists them in `MIGRATIONS`. Version 1 is the baseline: the schema as it was before versioning. `store.schemaVersion()` returns the recorded number.

On start, the store runs every migration the database has not seen, in order, in one transaction under an advisory lock. Replicas that boot together apply each migration once. A failed migration rolls back. The process stays up and logs the error, `/press/health` reports `ready: false` and `bootFailed: true`, and the platform does not serve.

To add one:

- Append `{ version, name, up }` to `MIGRATIONS`, one number above the last.
- Never edit a released migration. Fix it with a new one.
- Write it so a repeat run does no harm (`IF NOT EXISTS`, a guarded backfill).
- Test it in `test/migrations.test.mjs`: the store takes a `migrations` option for a custom list.

If the database is at a higher version than the code knows, the platform does not come up: the process stays up and logs `database schema is at version N, this platform knows up to M: upgrade the platform, do not downgrade`, and `/press/health` reports `ready: false` and `bootFailed: true`. Roll back by restoring a backup, not by running an older release. Take a backup before every upgrade (see [deployment](deployment.md#backups)).

## Deploy

```mermaid
flowchart TB
  repo[Repository] --> build["scripts/vercel/build.mjs"]
  build --> static[CDN static]
  build --> func[press-host.func]
  build --> drop["Dropped: docs, markdown, agent files"]
  func --> boot["handler.mjs starts dsh"]
  boot --> neon[(Neon Postgres)]
```

`vercel.json` installs hoisted and runs `node scripts/vercel/build.mjs`. Region is `gru1`. The build writes the Build Output API tree.

| Output | Contents | Served as |
|---|---|---|
| `.vercel/output/static` | `apps/studio` at `/press/studio/`, `apps/web` at `/c/<slug>`, and `apps/site` at `/` when the product has one | CDN |
| `functions/press-host.func` | `packages/core`, `plugins`, `config`, `profiles`, top-level `blueprints/*.yaml`, `evals/*.evals.yaml`, the allowlisted `node_modules`, `handler.mjs` | The `press-host` function |

Routes in the output send `/press/api/*`, `/press/v1/*`, `/press/health`, and `/press/channels/*` to the function. Static files are answered by the CDN first.

The function bundle is capped at 240 MB. `scripts/vercel/runtime-packages.json` is the package allowlist from a traced run. Model SDKs that load lazily are added from `EXTRA_ROOTS` in the build.

Required environment on the function: `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `PRESS_SECRET`, `PRESS_PUBLIC_URL`, and `PRESS_SETUP_CODE` (first access in Studio) or `PRESS_ADMIN_EMAIL` + `PRESS_ADMIN_PASSWORD`; plus `EMBED_*` when semantic search is required. The provider key is pasted in Studio (Modelos e provedores) and stored encrypted with `PRESS_SECRET`; a provider variable in the environment wins over it. `agentpress setup --deploy` sets all of this. The rest of the checklist is in [deployment.md](deployment.md).

### Files that stay out of the artifact

`scripts/vercel/exclude.mjs` is the predicate. The build applies it to every copy, including `node_modules`, then walks `.vercel/output` and exits if any rejected path is present. `.vercelignore` keeps the same paths off the upload, so they are not sent to the build environment either.

Rejected:

- `docs/`, including this file
- every `*.md` (`README.md`, `CONTRIBUTING.md`, `SECURITY.md`, notes inside plugins or dependencies)
- `.claude/`, `.cursor/`, `.agents/`, `.codex/`
- `.cursorrules`, `.cursorignore`

The profile also disables the `agent-instructions` row, which would read `AGENTS.md` / `CLAUDE.md` from the working directory into a prompt.

That filter is the Vercel artifact. A git checkout used as the working directory of a long-running process still has `docs/` on disk. `staticRoot` is `./apps`, so those files are not served over HTTP.

Kept, because the host reads them at boot:

- `blueprints/*.yaml` at the top of `blueprints/` (managed and starter clients)
- `evals/*.evals.yaml`, the suites named by `evals_file`

`blueprints/examples/` is not seeded and is not copied.

## Many clients

A client is a row in `press_tenants`. Adding one does not add a process or a database.

```mermaid
flowchart TD
  change[What is changing] --> kind{Change}
  kind -->|New client| row["Row in press_tenants"]
  kind -->|Published behavior| ver[New press_tenant_versions]
  kind -->|Plugin for every client| mode["network mode in settings"]
  kind -->|New plugin code| deploy["Deploy plugins/id"]
  kind -->|More traffic| replica["Sticky replica, same database"]
  kind -->|Separate data boundary| other["Second installation"]
```

### A new client, no deploy

`POST /press/api/tenants` requires `tenant.create`. It inserts the tenant from the spec, enables the `knowledge` plugin, and can attach an owner membership. Studio is that call. First boot also imports each non-managed `blueprints/*.yaml`, and only when the tenant table is empty.

Publishing writes `press_tenant_versions` and points the tenant's published spec at it. Customers then receive that spec, or an alpha/beta slice, through `assignRelease`.

`effectivePolicy` intersects the global policy and the tenant policy. The tenant can lower a budget, drop a model, or deny a tool. It cannot widen the global ceiling. Every enforcement point reads `effectivePolicy`.

People, from `policy.js`:

| Scope | Role | Reach |
|---|---|---|
| Installation | `platform_admin` | Every permission |
| Installation | `agency_manager` | Every client, for operations. No `policy.global.edit` |
| Installation | `auditor` | Read across clients |
| One client | `owner`, `editor`, `attendant`, `viewer` | That tenant only, via `press_memberships` |

`GET /press/api/tenants` returns the tenants that role can see.

Public entry is `/c/<slug>`. WhatsApp is `/press/channels/whatsapp`, and the plugin resolves the slug before a turn starts.

### Plugins across clients

Plugin code is loaded once. Who may use it is data.

`networkMode` in `plugins.js` is one of `blocked`, `available`, `default_on`, `required`. `blocked` also follows `press_plugin_global.allowed = false` and `deniedPlugins` on the global policy. `required` stays on for every client. `default_on` is on until the client saves a row. Before a mode change, each existing client keeps the enabled state it has now: a client that never saved a row gets that state written down, and leaving `required` or `blocked` writes a row for every client. Clients created afterward take the new mode. `PUT /press/api/global/plugins/:pid` is that switch. `press_plugin_kv` and plugin settings are per tenant. A secret set by the platform is not copied into a client-configured field.

A new capability is a directory `plugins/<id>/index.js` that default-exports `definePressPlugin`. The next deploy ships the file. Each client still enables it, unless the network mode says otherwise.

### Rules across clients

The system prompt is assembled in a fixed order so the provider prefix cache stays stable: persona and agent instructions, then `network_rules` (the setting, every client), then `spec.rules` (this client's version), then the platform rules fixed in `runtime.js`. `spec.rules` is validated in `blueprints.js` and published with the spec.

### A client whose spec lives in the repo

A blueprint with `managed: true` and a `version` is applied on every boot by `syncManagedBlueprints`. Bump `version` to publish that file to every database on the next deploy. `evals_file` must stay inside the project. Studio edits to that client are replaced by the file. Older versions remain in `press_tenant_versions` for rollback.

### More traffic on the same data

One process serves many clients because a turn waits on the model and on Postgres. The next step is another replica of the same host on the same database. Route each client to one replica: sticky on `/c/<slug>` or on the webhook path. Repeat the rate limits at the edge, because the in-process limiter does not see the other replica. Check `cacheSync: true` on `/press/health`.

On Vercel, Fluid instances are those replicas. Locks and rate limits are per instance.

### A separate boundary

A second company, a separate admin, or a different region is a second installation: its own Vercel project (or its own process), its own `DATABASE_URL`, its own `PRESS_ADMIN_*`, its own `PRESS_PUBLIC_URL`. `platform_admin` and `agency_manager` do not cross databases. Nothing in this process reads a tenant from another database.
