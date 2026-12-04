# Architecture

Process map, production artifact, and how clients are added: [system.md](system.md).

One Node process hosts every client. It is a single `dsh` host row (`press-core`, in
`profiles/press/cordis.patch.yml`) that owns all process singletons.

```
            HTTP (dsh webserver)
  /press/studio  /press/api  /press/v1  /c/<slug>  /press/channels/whatsapp/<slug>
        │             │           │          │                 │
        └──────── http.js: auth · RBAC · rate limits · CSP ────┘
                              │
                   runtime.js  TurnRuntime.runTurn()
     ┌────────────────────────┼──────────────────────────────┐
     │ 1. inbound hooks       │ 2. lexical routing            │ 3. dsh Agent per
     │   (redact, auto-reply) │   (sticky, zero model calls)  │   (conversation, agent,
     │                        │                               │    spec version)
     └────────────────────────┴──────────────┬────────────────┘
                                             │ tool calls
                      guard.js (every call)  │  plugins.js wrapper (every call)
                                             ▼
                                  plugin tools  ── ctx.fetch (egress-checked)
                                             │
                  pgstore.js (Postgres, DATABASE_URL, required) — every row has tenant_id
```

## Modules (`packages/core/src`)

| File | Responsibility |
|---|---|
| `index.js` | The host row: config schema, wiring, first-admin bootstrap, plugin folder loading, blueprint seeding. |
| `pgstore.js` | All persistence, on Postgres (`DATABASE_URL`/`POSTGRES_URL`, required in dev, tests and production). Every tenant read takes the tenant id as its first argument. Hash-chained audit log, chained under an advisory lock. Immutable versions with review status, and the per-client rollout (stable + alpha/beta tracks). |
| `product.js` | The product identity from `config/product.yaml` (`name`, `home`, `service`, `language`). The SDK re-exports it as `PRODUCT` and `isHome`. |
| `telemetry.js`, `telemetry-pg.js`, `telemetry-http.js`, `telemetry-host.js` | Trace records: the writer (buffered, bounded, retried), the Postgres table, the Studio and API routes, and the host wiring. |
| `releases.js` | Pure release logic: sticky customer buckets and version assignment (`assignRelease`), the exposure rule that decides when changing a rollout needs an approver, rollout validation, and the spec diff + suggested summary shown to reviewers. |
| `db.js` | The one shared Postgres pool (store, knowledge, telemetry). |
| `policy.js` | Studio permissions (global and per-client roles) and the run-time policy. `effectivePolicy` is the ONE place global and local layers combine. |
| `runtime.js` | A turn: hooks, routing, session composition, cost accounting, handoff between agents. |
| `plugins.js` | Plugin registry, per-call tenant resolution, settings layering, egress (`guardedFetch`). |
| `guard.js` | Execution guard installed on `ctx.tools.guard`: default-deny outside the roster. |
| `http.js` | Every route, authentication, rate limits, security headers, static files. |
| `limits.js` | In-process rate limiter and concurrency gate. |
| `blueprints.js` | YAML import/export and `validateSpec`, shared by import and Studio saves. |
| `sdk.js` | `definePressPlugin` and every helper a plugin may use: the only module a plugin imports. |
| `board.js` | The card protocol plugins share: the card of a task turn, and the standing card and batches of an agent that looks for work ([scouts.md](scouts.md)). |
| `offline.js` | Deterministic model adapter used without a key and in benchmarks. |
| `knowledge.js` | The knowledge service: collections, documents, imports, and search across own collections + connector plugins (RRF). |
| `pgvector.js` | Postgres + pgvector backend (hybrid search in one query). `db.js` owns the shared pool. |
| `ingest.js`, `embeddings.js`, `connectors.js` | Chunking/extraction/crawler; OpenAI-compatible embeddings; Google SA tokens and AWS SigV4 for connectors. |
| `assistant.js` | The Studio knowledge assistant: an agent on the same roster/guard whose tools build the RAG. |

## Boundaries

`test/architecture.test.mjs` enforces these on every `pnpm test`:

- A plugin imports `sdk.js`, its own files and `node:` modules. Not the core's other modules, not another plugin.
- Plugins work together through services on `ctx.press`, published by the one that owns the capability:
  `ctx.press.calendar` (`google_calendar`), `ctx.press.ownerMail` (`meetings`). Keys stay with their owner.
- A plugin reads only its own settings, storage and connected account, and never writes SQL.
- Plugin traffic uses `ctx.fetch`, or `pluginFetch(press, tenant, id)` outside a tool call.
- Tool names start with the plugin id.
- The core does not import or name a plugin, its tools or its card fields. A plugin registers itself: `onLead`,
  `onCard` (what a person may do to its cards, and when an agent may not move one), `registerJob`,
  `registerChannel`, and `evals` and `impliedBy` in its definition. The one tool name the core knows is its own
  contract, `KNOWLEDGE_TOOL` in `policy.js`.

There are no exceptions today. A new one is a line in that test, with its reason.

## Isolation model

A client's identity is never taken from anything the model writes.

1. **Roster.** Every live dsh session is registered in `TurnRuntime.live`, keyed by the
   session id the harness stamps on each call, with its tenant, conversation and the
   exact tool set it may use.
2. **Visibility.** At session creation `ctx.tools.restrict({ allow })` hides every tool
   the agent should not have, so the model never sees it.
3. **Execution guard.** `guard.js` re-checks every call against the roster. It is
   monotonic: no other listener can undo its denial. A call from a session outside the
   roster is refused.
4. **Plugin wrapper.** `PluginRegistry.executeFor` checks again that the plugin is
   globally allowed, enabled for the client and not denied by policy, then hands the
   plugin a context built from the roster (`ctx.tenant`, `ctx.kv`, `ctx.press`), so
   plugin code cannot address another client's data through the SDK.
5. **Store.** Tenant data methods require the tenant id; knowledge search filters by
   tenant inside the SQL.

The harness rows a customer-service host must not have (shell, filesystem, web,
subagents, the coding console) are **disabled** in the profile, not merely filtered.

## Policy: local can only narrow global

The platform admin sets the global policy (models, budget ceilings, steps per turn,
denied tools and plugins, egress allowlist). A client's local policy can only make it
stricter. `effectivePolicy()` computes the intersection; `validateLocalPolicy()` explains
refusals in Studio. Every enforcement point reads `effectivePolicy()`.

## Cost and latency

- Hooks may answer with zero model calls (greeting, out-of-hours).
- Routing is lexical and sticky: zero model calls.
- The system prompt per (client, agent, spec version) never changes inside a session,
  so DeepSeek's prefix cache serves it from the second turn on.
- A per-turn step cap and a monthly budget per client bound the worst case.

## Scaling limits (read before growing)

State that lives in the process: the session roster, per-conversation locks, rate
limiters, the WhatsApp dedupe set. Consequences:

- **Replicas share the cache, not the conversation state.** The store keeps settings,
  clients (with their rollout) and plugin rows in a write-through memory cache, read on
  every turn and tool call. Every cached write is announced with `NOTIFY press_cache`
  and every replica `LISTEN`s, reloads the row and drops the sessions built from the old
  state: halting a canary, tightening a policy or turning a plugin off on one replica
  reaches all of them in one round trip. A dropped listener reconnects and resyncs
  everything; a full resync also runs every `PRESS_CACHE_RESYNC_MS` (5 min).
  A suspended serverless instance hears no notice, so every request also compares the
  sequence `press_cache_rev` with the one its cache reflects, and reloads when it moved. `/press/health`
  reports `cacheSync`. What is still per process: per-conversation locks, rate limits and
  the WhatsApp dedupe set. So with more than one replica, route by client (sticky on the
  `/c/<slug>` path or the channel webhook) and repeat the rate limits at the load balancer.
  Scale vertically first; one process serves many clients because turns are I/O-bound.
- **The store contract.** Settings, clients and plugin rows are read synchronously from the
  write-through cache (`getSetting`, `getTenant*`, `listTenants`, `getPluginGlobal`,
  `getTenantPlugin`, `listTenantPlugins`); every other store method is awaited.
- To go fully multi-node without sticky routing: move the roster/locks to a shared
  service (the cache already follows over LISTEN/NOTIFY).
- `data/sessions/` (dsh session logs) grows with every conversation. Rotate it; see
  [deployment.md](deployment.md).

## Blueprint format

Blueprints are format 1 (`format: 1` at the top). The importer is strict: unknown keys at the top
level, in `spec` and in an agent are refused. Retired keys (`spec.policy`, `spec.director`,
`agents[].knowledge`, `agents[].temperature`, `theme.show_trace`) are refused on import and dropped
from drafts. Routing is lexical, the tier comes from `agents[].tier`, the step cap from
`agents[].max_steps`, and model settings come from the platform policy. Field reference:
[blueprints.md](blueprints.md). The rules for changing the format: [stability.md](stability.md).

Closed answers are the `director` plugin. Its plays are data in the blueprint, and the core has no
closed-answer module.
