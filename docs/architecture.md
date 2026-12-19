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
                  pgstore.js (Postgres, DATABASE_URL, required) — tenant data rows carry tenant_id
```

## System context

Who talks to the process, and what the process talks to. The diagram shows what is in the code
today: `http.js` routes, `config/providers.yaml`, `plugins/channel_whatsapp`, `/press/cron/tick`.

```mermaid
flowchart LR
  visitor["Visitor<br/>browser at /c/slug"]
  operator["Operator<br/>browser at /press/studio"]
  contact["Customer on WhatsApp"]
  scheduler["Scheduler<br/>calls /press/cron/tick"]

  subgraph host["One Node process: dsh --profile press"]
    http["http.js<br/>routes, auth, limits"]
    core["runtime.js, guard.js,<br/>plugins.js, policy.js"]
    plugins["plugins/*<br/>tools, hooks, channels, jobs"]
    studio["apps/studio and apps/web<br/>static files"]
  end

  pg[("Postgres + pgvector<br/>all state, one database")]
  models["Model providers<br/>DeepSeek, Anthropic, OpenAI,<br/>Gemini, OpenRouter, local server"]
  embed["Embeddings<br/>built-in model or an API"]
  meta["Meta WhatsApp Cloud API"]
  ext["Other APIs a plugin calls<br/>CRM, calendar, search index"]
  sink["Log and trace sinks<br/>Datadog, OTel collector, webhook"]

  visitor -->|"chat page and SSE"| http
  operator -->|"Studio and /press/api"| http
  contact --> meta
  meta -->|"signed webhook"| http
  scheduler --> http
  http --> studio
  http --> core
  core --> plugins
  core --> pg
  core -->|"one session per conversation"| models
  core --> embed
  plugins -->|"ctx.fetch, egress checked"| ext
  plugins -->|"WhatsApp send"| meta
  plugins -->|"observability plugin"| sink
```

Postgres is the only store. Provider keys, the licence key and the admin password come from the
environment: [reference/configuration.md](reference/configuration.md). The provider catalog is
`config/providers.yaml`; a provider is on when its key is set.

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
| `edition.js` | Editions and licence keys: the Community caps, offline Ed25519 key verification, and the cap checks ([editions.md](editions.md)). |
| `evals.js` | Eval suites as data, and the engine that runs them over HTTP (CLI) or the turn runtime (Studio). |
| `memory.js` | Fresh-session prompt planning: closes idle sections with extractive summaries instead of replaying the whole transcript. |
| `migrations.js` | Versioned schema migrations, run once each under an advisory lock, with the downgrade guard ([system.md](system.md#schema-and-migrations)). |
| `retrieval.js` | Retrieval evals with drift detection: content-addressed chunk ids and checks of relevance labels against the live corpus. |
| `signin.js` | Studio sign-in through a plugin that declares `signIn` (SSO): signed state, PKCE, nonce, the browser-binding secret, and the user lookup. The plugin only talks to the identity provider ([security.md](security.md)). |
| `connections.js` | The OAuth 2.0 connection flow for plugins that declare `connection` (state signed, PKCE). |
| `brand.js` | Brand import: reads a client's public site into a theme, a starting persona and a first knowledge document, with no model. |
| `email.js` | The client's e-mails in its own theme, as table markup with a plain-text half. |
| `leads.js` | Lead field cleaning, the same for chat, the Studio form and imported lists. |
| `site.js` | Finds the landing page files (`apps/site`) for the host and the Vercel build. |
| `providers.cjs` | The model catalog from `config/providers.yaml`: which models exist, which are usable (key present) and their prices. CommonJS so the profile patch can read it. |

### Component map

Arrows are static `import` lines in `packages/core/src`, grouped by role. Small leaf modules
(`time.js`, `tokens.js`, `html.js`, `product.js`, `i18n.js`, `i18n-text.js`, `password.js`,
`semver.js`) are left out of the arrows to keep the picture readable. `sdk.js` also
re-exports helpers from several modules, so a plugin reaches them without importing them.

```mermaid
flowchart TB
  subgraph entry["Entry"]
    index["index.js<br/>host row, boot"]
  end
  subgraph surface["Surface"]
    http["http.js"]
    limits["limits.js"]
    brand["brand.js"]
    email["email.js"]
    site["site.js"]
  end
  subgraph turn["Turn"]
    runtime["runtime.js<br/>TurnRuntime"]
    guard["guard.js"]
    memory["memory.js"]
    offline["offline.js"]
    releases["releases.js"]
  end
  subgraph plug["Plugins"]
    plugins["plugins.js<br/>PluginRegistry"]
    sdk["sdk.js<br/>definePressPlugin"]
    connections["connections.js<br/>OAuth"]
  end
  policy["policy.js<br/>roles, effectivePolicy"]
  subgraph publish["Publish"]
    blueprints["blueprints.js"]
    evals["evals.js"]
    edition["edition.js"]
  end
  subgraph kb["Knowledge"]
    knowledge["knowledge.js"]
    assistant["assistant.js"]
    pgvector["pgvector.js"]
    ingest["ingest.js"]
    retrieval["retrieval.js"]
    embeddings["embeddings.js"]
  end
  subgraph store["Store"]
    pgstore["pgstore.js"]
    migrations["migrations.js"]
    db["db.js<br/>one pool"]
  end
  subgraph tel["Telemetry"]
    telemetry["telemetry.js"]
    telhost["telemetry-host.js"]
    telhttp["telemetry-http.js"]
    telpg["telemetry-pg.js"]
  end
  pluginfolder["plugins/*/index.js"]

  index --> http & runtime & guard & plugins & pgstore & blueprints & knowledge & assistant & telhost & edition
  index --> embeddings & pgvector & limits & offline
  http --> blueprints & plugins & policy & releases & evals & edition & telhttp & retrieval
  http --> limits & brand & email & site & connections & ingest
  runtime --> plugins & policy & releases & telemetry & memory & offline
  guard --> plugins & policy
  plugins --> policy & telemetry & connections
  blueprints --> policy & releases & evals & edition & email
  evals --> runtime
  assistant --> plugins & policy & blueprints & knowledge
  knowledge --> plugins & ingest & retrieval
  pgvector --> db & ingest & retrieval
  retrieval --> ingest
  pgstore --> migrations
  telhost --> telemetry & telpg & db
  telhttp --> telemetry
  telpg --> telemetry
  sdk --> connections
  pluginfolder -->|"the only core import"| sdk
```

Two things the picture shows. `pgstore.js` imports only `migrations.js` and small helpers
(`tokens.js`, `leads.js`, `time.js`, `product.js`), and none of `runtime.js`, `http.js` or
`plugins.js`, so the store runs alone in a test (`testStore()` in `test/helpers.mjs`).
`evals.js` imports `runtime.js`, so a suite can run turns in process.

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

- The same rules apply to the plugins in `ee/` (paid, under [../ee/LICENSE](../ee/LICENSE)). The core
  never imports `ee/`. A plugin reaches the core only through the SDK, for example the `signIn`
  field, which `signin.js` serves without knowing any plugin.

There are no exceptions today. A new one is a line in that test, with its reason.

## A chat turn

One visitor message, from `POST /press/v1/chat` to the last SSE frame. Names are the real
functions: the route in `http.js`, `TurnRuntime.runTurn` and its private `#turn` in `runtime.js`,
`installGuard` in `guard.js`, `PluginRegistry.executeFor` in `plugins.js`.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant H as http.js
  participant R as runtime.js
  participant S as pgstore.js
  participant P as plugins.js
  participant A as dsh agent session
  participant M as Model provider
  participant G as guard.js
  participant T as Plugin tool
  participant L as Telemetry

  B->>H: POST /press/v1/chat, site, visitor, text
  H->>H: rate limit by IP, publicTenant(site), VISITOR pattern, limit by visitor
  H->>H: acquireTurn(tenant.id), 503 when the gate is full
  H->>R: runTurn(tenant, channel web, externalId visitor, text, onEvent)
  R->>S: getOrCreateConversation
  R->>R: withLock(conversation.id), one turn at a time per conversation
  R->>R: assignRelease picks alpha, beta or stable spec
  R->>L: open span turn
  Note over R: refuse when no published spec, tenant paused, or KILL file exists
  loop each enabled plugin with an inbound hook
    R->>P: hooks.inbound(message, toolContext)
    P-->>R: rewritten text or a reply
  end
  R->>S: addMessage user
  alt conversation is with a human
    R-->>H: handoff-active, no answer
  else a hook replied
    R-->>H: done, route hook:plugin, zero model calls
  else budget spent
    R-->>H: done, refused
  else
    R->>R: route by words, sticky, zero model calls
    R->>R: sessionFor, toolsFor, personaFor
    R->>A: create session, tools.restrict(allow)
    R->>A: followup(user message)
    loop until the model stops asking for tools
      A->>M: stream completion
      M-->>A: text and tool calls
      A->>G: check(exec)
      alt the guard has no objection
        G-->>A: allowed
        A->>P: executeFor(plugin, tool, args)
        P->>P: tenant active, plugin enabled, tool not denied
        P->>T: execute(args, ctx from the roster)
        T-->>P: result or error object
        P-->>A: JSON result
      else the guard refuses, KILL file, roster, step cap or policy
        G-->>A: reason string, and a guard.denied event
      end
      A-->>R: deltas, usage, tool spans
      R-->>H: SSE agent, tool, delta
    end
    R->>R: transfer_to_agent, at most one hop
    R->>R: on provider error, cool the model down and retry on the next one, at most twice
    loop each enabled plugin with an outbound hook
      R->>P: hooks.outbound(reply)
    end
  end
  Note over R,S: every branch except the human handoff ends here
  R->>S: recordRun, addMessage assistant
  R->>L: end span turn with tokens, cost, route
  Note over L: records are buffered and written to press_telemetry in batches
  R-->>H: done, runId, usage, version, track
  H-->>B: SSE done, stream closed, turn slot released
```

What to notice:

- The tenant comes from the slug in the request body, resolved by `publicTenant`. It is stored in
  the roster entry (`TurnRuntime.live`). Nothing the model writes can change it.
- Steps with no model call (inbound hooks, routing, the budget check) come before the session is
  built, so a greeting or an out-of-hours answer costs nothing.
- The guard runs on every tool call, and `executeFor` checks again. Two independent layers.
- The run id is the trace id. Studio's Execuções page links to the trace by it.
- `evals.js` and Studio's playground call the same `runTurn`. They differ in `useDraft` or `release`,
  which pick the draft or an exact version instead of `assignRelease`.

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

### Where the tenant id lives

```mermaid
flowchart TB
  req["Request<br/>slug in the body, webhook path,<br/>or the signed-in membership"]
  http["http.js<br/>resolves the tenant row<br/>from the slug or key"]
  roster["TurnRuntime.live<br/>session id to tenant id,<br/>agent slug, tool set"]
  ctxp["Plugin context<br/>ctx.tenant, ctx.kv, ctx.settings<br/>built from the roster"]

  subgraph pg["Postgres: one database, tenant data rows carry tenant_id"]
    t1[("press_tenants,<br/>press_tenant_versions")]
    t2[("press_conversations,<br/>press_messages, press_runs")]
    t3[("press_kb_collections,<br/>press_kb_docs, press_kb_chunks")]
    t4[("press_tenant_plugins<br/>enabled and settings per client")]
    t5[("press_plugin_kv,<br/>press_leads, press_cards")]
    gl[("press_plugin_global,<br/>press_settings<br/>platform level, no tenant")]
  end

  req --> http --> roster --> ctxp
  http -->|"first argument of every<br/>tenant read"| t1
  roster -->|"tenant id from the roster"| t2
  ctxp -->|"kvGet and kvSet,<br/>plugin id and tenant id"| t5
  ctxp -->|"settingsFor(tenant, plugin)"| t4
  ctxp -.->|"defaults, then global,<br/>then tenant"| gl
  roster -->|"search filters tenant_id in SQL"| t3
```

Each box on the left of the database is a place where the tenant id is carried, not looked up
again from the model's words. A client has its own enable flag and settings per plugin
(`press_tenant_plugins`). Platform rows (`press_plugin_global`, `press_settings`) hold the
network-level defaults and the global policy. `PluginRegistry.settingsFor` layers them as
defaults, then global, then tenant. A `secret` setting that a client may set does not inherit
the global value, so a platform credential never reaches code a client configures.

## Policy: local can only narrow global

The platform admin sets the global policy (models, budget ceilings, steps per turn,
denied tools and plugins, egress allowlist). A client's local policy can only make it
stricter. `effectivePolicy()` computes the intersection; `validateLocalPolicy()` explains
refusals in Studio. Every enforcement point reads `effectivePolicy()`.

Layers, from the widest to the narrowest. Each one can only remove what the one above allows.

```mermaid
flowchart TB
  code["DEFAULT_GLOBAL_POLICY<br/>defaults in policy.js"]
  glob["Global policy<br/>setting global_policy<br/>PUT /press/api/global/policy<br/>validateGlobalPolicy"]
  net["Network plugin rules<br/>setting network_plugins<br/>mode: blocked, available,<br/>default_on, required<br/>and locked settings"]
  local["Local policy of one client<br/>tenant.policy<br/>validateLocalPolicy"]
  eff["effectivePolicy(global, local)<br/>models, denied tools and plugins,<br/>budget, steps, egress, review"]
  agent["One agent in the spec<br/>tools allow-list, max_steps,<br/>tier mapped to an allowed model"]
  run["What the turn may do<br/>toolsFor, modelFor,<br/>maxSteps = min(agent, policy)"]

  code --> glob --> eff
  local --> eff
  net -->|"isEnabled"| run
  eff --> run
  agent --> run
```

How each field combines, from `effectivePolicy` in `policy.js`: allowed models are the
intersection; denied tools and denied plugins are the union; the monthly budget is the smaller of
the client's value and the global ceiling; steps per turn is the smaller of the two; the egress
allowlist can only shrink; private URLs stay off unless both layers allow them; review is
required if either layer asks for it.

## Plugin lifecycle

From a folder on disk to a tool call, with the checks on the way. The load step is `loadPlugins`
in `index.js`. The definition checks are in `definePressPlugin` (`sdk.js`). The registry is
`PluginRegistry` in `plugins.js`.

```mermaid
flowchart TB
  boot["loadPlugins()<br/>after the admin bootstrap"]
  scan{"Folder in pluginDirs<br/>with an index.js?"}
  skip1["Skipped: name starts with _<br/>or listed in disabledPlugins"]
  imp["import(index.js)<br/>definePressPlugin runs"]
  bad["Definition invalid or the module throws<br/>logged, audit plugin.load_failed,<br/>platform keeps running"]
  req{"requires range<br/>satisfies PLATFORM_VERSION?"}
  inc["Skipped, audit plugin.incompatible"]
  reg["registerPlugin<br/>refuses a repeated id or a tool<br/>another plugin owns,<br/>registers each tool through wrapTool"]
  net{"Network mode<br/>blocked, available,<br/>default_on, required"}
  off["Not usable by any client"]
  tenant{"Enabled for this client?<br/>press_tenant_plugins,<br/>PUT /tenants/:id/plugins/:pid"}
  deny{"Plugin or tool denied<br/>by effective policy?"}
  tools["toolsFor intersects the agent's tool list<br/>with enabled plugins,<br/>session gets tools.restrict(allow)"]
  run["Tool call: guard.js, then executeFor<br/>checks the tenant, the plugin and the tool again"]
  fetch["ctx.fetch = guardedFetch<br/>1. declared network:host permission<br/>2. egress allowlist<br/>3. private address blocked<br/>4. DNS result must be public<br/>5. redirects not followed, 20 s limit"]

  boot --> scan
  scan -->|"no"| skip1
  scan -->|"yes"| imp
  imp -->|"error"| bad
  imp --> req
  req -->|"no"| inc
  req -->|"yes"| reg
  reg --> net
  net -->|"blocked"| off
  net -->|"required, default_on, available"| tenant
  tenant -->|"no"| off
  tenant -->|"yes"| deny
  deny -->|"yes"| off
  deny -->|"no"| tools
  tools --> run
  run -->|"plugin calls the network"| fetch
```

Turning a plugin on for a client under release review needs an approver when the plugin adds tools,
because every agent without an explicit tool list gets them at once. Turning it off never waits.

## Releases and rollout

A version is an immutable snapshot of a client's spec. This is the state machine in `releases.js`
and the routes in `http.js` (`submitRelease`, `/releases/:v/review`, `/releases/:v/withdraw`,
`PUT /rollout`, `POST /rollback`). Without review a submit is approved on the spot.

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Pending: submit, client requires review
  Draft --> Approved: submit, no review required
  Pending --> Approved: approve, not by the author unless allowed
  Pending --> Rejected: reject, a note of 5 characters or more
  Pending --> Withdrawn: author or approver withdraws
  Rejected --> [*]
  Withdrawn --> [*]

  state Approved {
    Held --> Alpha: rollout, percent 1 to 100
    Held --> Beta: rollout, percent 1 to 100
    Held --> Stable: rollout or rollback
    Alpha --> Beta: move to another track
    Beta --> Alpha: move to another track
    Alpha --> Stable: promote
    Beta --> Stable: promote
    Alpha --> Held: halt
    Beta --> Held: halt
    Stable --> Held: a newer version becomes stable
  }
```

How a customer lands on a track: `bucketOf` hashes the client id and `channel:externalId` to a number
from 0 to 99. Alpha takes buckets below its percentage, beta takes buckets from `100 - percent`
upward, and everyone else gets stable. Raising a percentage only adds people, and alpha and beta
grow from opposite ends, so one never reshuffles the other.

```mermaid
flowchart LR
  subgraph bar["Bucket 0 to 99, one number per customer"]
    a["0 .. alpha percent<br/>alpha version"]
    s["the rest<br/>stable version"]
    b["100 - beta percent .. 99<br/>beta version"]
  end
  a --- s --- b
```

Widening a version that was never stable needs an approver when the client requires review
(`widenedVersions`, `applyRollout`). Halting a canary, lowering a percentage or rolling back to a
version that was stable before only needs `tenant.publish`, so stopping a bad release never waits.

## Boot sequence

What `apply()` in `index.js` does, in order. The wiring (steps 1 to 6) runs at once. The store opens
in the background (`store.ready`). The chain in steps 7 to 11 (`bootstrap`, `loadPlugins`, `seed`,
`syncManaged`) waits for it. The HTTP server already accepts requests meanwhile, and a request
waits for `store.ready` too.

```mermaid
flowchart TB
  s1["1. providers.loadCatalog(config/providers.yaml)<br/>decide online or offline mode"]
  s2["2. DATABASE_URL present?<br/>no: throw, the process does not start"]
  s3["3. Start store.ready in the background:<br/>open pool, BEGIN, advisory lock,<br/>runMigrations, COMMIT,<br/>load settings, clients and plugin rows,<br/>LISTEN press_cache"]
  mig{"Database schema newer<br/>than this code?"}
  stop["store.ready rejects:<br/>upgrade the platform, do not downgrade.<br/>The process stays up and cannot serve"]
  s4["4. Telemetry created,<br/>buffers until Postgres is attached"]
  s5["5. PluginRegistry, TurnRuntime.install,<br/>knowledge service, edition getter"]
  s6["6. Guard installed, ctx.press provided,<br/>HTTP routes registered"]
  s7["7. bootstrap, after store.ready:<br/>log the edition,<br/>apply PRESS_ADMIN_EMAIL and PASSWORD,<br/>create the first admin and token file<br/>when no user exists"]
  s8["8. loadPlugins from plugins/* and ee/*"]
  s9["9. seed blueprints/*.yaml<br/>only when there are no clients,<br/>skips managed: true"]
  s10["10. syncManagedBlueprints<br/>on every boot"]
  ready["11. boot.ready = true<br/>log: press: ready"]

  s1 --> s2 --> s3 --> s4 --> s5 --> s6 --> s7 --> s8 --> s9 --> s10 --> ready
  s3 -.->|"in the background"| mig
  mig -->|"yes"| stop
  mig -->|"no, migrations applied"| s7
```

Facts that follow from the code:

- `GET /press/health` answers while the chain is still running. `ready` is true once the chain
  finished without an error.
- If a step in the chain throws, the error is logged, `ready` stays false and `bootFailed` is true.
  The error text is only in the log.
- A plugin that fails to load, and a blueprint that fails to seed, are logged and audited and do not
  stop the chain.
- The first-admin token is written to `data/admin-token.txt` when the database has no users. A
  failed write is a warning in the log (`press: could not write ...`). With `PRESS_ADMIN_EMAIL` and
  `PRESS_ADMIN_PASSWORD` set, no token file is created and nobody needs one.
- Several replicas can start together. The migration lock makes each migration run once.

## Edition and licence checks

An installation is Community unless it holds a valid signed key. `edition.js` reads the key with
no network call. Caps are checked when a project or an agent is added. The 402 status is raised in
two places, and `blueprintOr400` in `http.js` keeps it as 402 instead of turning it into 400.

```mermaid
flowchart TB
  key["Key source<br/>PRESS_LICENSE_KEY wins,<br/>else setting license_key"]
  get["registry.edition getter in index.js<br/>re-reads when the key changes"]
  read{"readLicense(key)"}
  empty["No key: Community"]
  bad["Bad key: Community plus a problem text<br/>too long, prefix not apl2,<br/>no key in VENDOR_KEYS or unknown kid,<br/>bad signature,<br/>unknown edition, bad caps,<br/>expired more than 14 days ago"]
  ok["Valid key: edition, caps, features<br/>grace = true when past exp<br/>but inside 14 days"]

  key --> get --> read
  read -->|"empty"| empty
  read -->|"invalid"| bad
  read -->|"valid"| ok

  subgraph enforce["Where the caps are checked"]
    imp["importBlueprint, blueprints.js<br/>new client: projectCapacityProblem<br/>existing client: agentCapacityProblem"]
    draft["writeDraft, http.js<br/>PUT /tenants/:id/draft:<br/>agentCapacityProblem"]
  end
  empty --> enforce
  ok --> enforce
  bad --> enforce
  enforce -->|"over a cap and the agent count grows"| r402["402 with the reason"]
  enforce -->|"otherwise"| pass["Allowed"]

  put["PUT /global/license<br/>policy.global.edit"] -->|"readLicense says invalid"| r422["422 with the reason, key not saved"]
  put -->|"valid or empty"| save["Saved in press_settings,<br/>audit license.update"]
  save --> key
```

Notes:

- Removing or editing agents is always allowed, so an installation over its caps keeps running.
- Blueprint seeding goes through `importBlueprint`, so a seed over the cap logs the 402 and goes on.
- The platform verifies keys against the vendor keyring ([licence-keys.md](licence-keys.md)). The keyring
  holds `vk-2026a` from release 1.5.0 on. In 1.4.0 and older it is empty, so every key is refused and
  the installation runs as Community. A key signed by any other private key fails the signature check.
- `hasFeature(edition, feature)` is called in two places. `PluginRegistry.licensed()` in `plugins.js`
  turns off a plugin that names a `feature` the key lacks (`isEnabled` returns false, and `signin.js`
  does not offer its method). `needFeature()` in `http.js` answers 402 for custom roles and audit
  export. With no edition (tests, embedding) everything is allowed. Details and key format:
  [editions.md](editions.md).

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
