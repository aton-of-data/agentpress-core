# Configuration reference

Every environment variable the platform reads, and every key of the `press-core` host row.
`test/openapi.test.mjs` scans `packages/core/src` and `scripts/dev.mjs` and fails when a variable
they read is missing from this page, so the list cannot fall behind the code.

How a value reaches the process:

1. `pnpm dev` copies `.env.example` to `.env` when there is none, then loads `.env` with
   `process.loadEnvFile`. A variable already set in the shell wins over `.env`.
2. The harness profile `profiles/press/cordis.patch.yml` reads `PRESS_DATA_DIR`, `PRESS_HOST`,
   `PRESS_PORT` and `PRESS_PUBLIC_URL` and passes them to the host rows.
3. Everything else is read by the core when it starts or when it handles a request.

An empty value is the same as unset for most variables. Change a variable, then restart.
Secrets (keys, tokens, passwords) belong in the environment or a secret store, never in a
blueprint or in git.

## Server and network

| Name | Default | What it does | Read in |
|---|---|---|---|
| `PRESS_HOST` | `127.0.0.1` | Address the web server binds. Use `0.0.0.0` only inside a container. `PRESS_AUTH_DISABLED` is ignored unless this is a loopback address. | `profiles/press/cordis.patch.yml`, `packages/core/src/http.js`, `scripts/dev.mjs` |
| `PRESS_PORT` | `8787` | Port of the web server. | `profiles/press/cordis.patch.yml`, `scripts/dev.mjs` |
| `PRESS_PUBLIC_URL` | `http://127.0.0.1:<PRESS_PORT>` | Public origin: chat links shown in Studio, the OAuth callback and the SSO callback (`/press/sso/callback`). SSO needs it. Set it to the HTTPS origin in production. | `profiles/press/cordis.patch.yml` (becomes `publicUrl`) |
| `PRESS_TRUST_PROXY` | `0` | `1` makes the first `X-Forwarded-For` address the client address for rate limits. Set it only behind a reverse proxy you control. | `packages/core/src/index.js` (same as `trustProxy`) |
| `PRESS_DATA_DIR` | `./data` | Folder for session logs, `admin-token.txt` and the local embedding model cache (`models/`). Created on first use. | `profiles/press/cordis.patch.yml`, `packages/core/src/embeddings.js`, `scripts/dev.mjs` |
| `PRESS_LLM_MODE` | `auto` | `auto` (online when a provider has a key), `online` or `offline` (no model calls, answers quote the knowledge base). Applies when the host row has `llmMode: auto`. `pnpm offline` sets `offline`. | `packages/core/src/index.js`, `scripts/dev.mjs` |
| `PRESS_PRODUCT_FILE` | none | Path to a product identity file (`config/product.yaml` format). Searched before the working directory and the repository. | `packages/core/src/product.js` |
| `PRESS_PROVIDERS_FILE` | `config/providers.yaml` | Path to the providers file. The host row key `providersFile` does the same. | `packages/core/src/providers.cjs` |

## Database and cache

| Name | Default | What it does | Read in |
|---|---|---|---|
| `DATABASE_URL` | none (required) | Postgres with pgvector. The core refuses to start without it or `POSTGRES_URL`. | `packages/core/src/db.js`, `scripts/dev.mjs` |
| `POSTGRES_URL` | none | Used when `DATABASE_URL` is unset (the Vercel Postgres integration sets it). | `packages/core/src/db.js`, `scripts/dev.mjs` |
| `PG_POOL_MAX` | `5` | Maximum connections in the pool. | `packages/core/src/db.js` |
| `PRESS_LISTEN_URL` | none | Direct (unpooled) connection used for `LISTEN/NOTIFY` between replicas. Needed behind PgBouncer or a pooled URL. | `packages/core/src/index.js` |
| `DATABASE_URL_UNPOOLED` | none | Picked up for the listen connection when `PRESS_LISTEN_URL` is unset. | `packages/core/src/index.js` |
| `POSTGRES_URL_NON_POOLING` | none | Same, second fallback. | `packages/core/src/index.js` |
| `PRESS_CACHE_LISTEN` | on | `0` turns the replica listener off (single process, serverless). | `packages/core/src/index.js` |
| `PRESS_CACHE_RESYNC_MS` | the store's own default | Interval of the full cache resync, a safety net for lost notices. | `packages/core/src/index.js` |

## Administrator and sessions

| Name | Default | What it does | Read in |
|---|---|---|---|
| `PRESS_ADMIN_EMAIL` | none | E-mail of the platform administrator who signs in with a password. Used with `PRESS_ADMIN_PASSWORD`. | `packages/core/src/index.js` |
| `PRESS_ADMIN_PASSWORD` | none | Password applied while that account has none (first boot). Minimum 10 characters; a shorter one is ignored with a warning. | `packages/core/src/index.js` |
| `PRESS_ADMIN_PASSWORD_RESET` | off | `1` applies `PRESS_ADMIN_PASSWORD` again on this boot. Remove it afterwards. | `packages/core/src/index.js` |
| `PRESS_ADMIN_TOKEN` | generated | A fixed first-admin token. Used only on the first boot, when the database has no users. Without it a random token is written to `<PRESS_DATA_DIR>/admin-token.txt`. | `packages/core/src/index.js`, `scripts/dev.mjs` |
| `PRESS_SESSION_DAYS` | `14` | Lifetime of a session token from `POST /press/v1/auth/login` and from accepting an invitation. | `packages/core/src/http.js` |
| `PRESS_LOCKOUT_FAILS` | `20` | Failed logins for one e-mail in 15 minutes before that account answers 429. | `packages/core/src/http.js` |
| `PRESS_INVITE_HOURS` | `72` | Lifetime of an invitation link, clamped to 1 to 336 hours. | `packages/core/src/http.js` |
| `PRESS_SECRET` | random per process | Signs the state of plugin connections (OAuth) and of Studio sign-in through SSO, and encrypts (AES-256-GCM) the provider API keys saved in Studio. Set the same value on every instance, or a connection or an SSO sign-in started on one instance cannot finish on another; without it Studio refuses to save a key. | `packages/core/src/connections.js`, `packages/core/src/signin.js`, `packages/core/src/provider-keys.js` |
| `PRESS_SETUP_CODE` | unset | One-time code (20+ characters) of the first-access link `/press/studio/#/primeiro-acesso?codigo=…`: while nobody can sign in yet (no password and no live token), it lets the person who deployed create the first platform administrator in Studio. It stops working once used (`setup_done`), even if it stays set. A code ending in `.<unix seconds>` stops working at that moment; `agentpress setup` generates one valid for 72 hours (`--new-code` makes another). | `packages/core/src/first-access.js` |
| `PRESS_LICENSE_KEY` | none | Licence key for Enterprise. Wins over a key saved in Studio. Without a valid key the edition is Community (3 projects, 10 agents). The features `sso`, `custom_roles`, `audit_export` and `white_label` need a key that lists them. See [../editions.md](../editions.md). | `packages/core/src/index.js` |
| `PRESS_LICENSE_REQUIRE_PQ` | none | Set to `1` to refuse a licence key on a Node runtime without ML-DSA-65 (Node 24.7 or newer). Without it such a key is accepted on its Ed25519 signature alone and the edition shows `pq: false`. See [../licence-keys.md](../licence-keys.md). | `packages/core/src/edition.js` |
| `PRESS_TELEMETRY` | on | `off` (also `0`, `false`) turns the daily check-in off. `print` logs the exact payload once and sends nothing. See [../telemetry.md](../telemetry.md). | `packages/core/src/checkin.js` |
| `DO_NOT_TRACK` | unset | `1` turns the daily check-in off, like `PRESS_TELEMETRY=off`. | `packages/core/src/checkin.js` |
| `VERCEL` | set by Vercel | Read only to name the runtime (`vercel`) in the check-in. | `packages/core/src/checkin.js` |
| `NODE_TEST_CONTEXT` | set by `node --test` | The check-in is off when it is set. | `packages/core/src/checkin.js` |
| `PRESS_CHECKIN_URL` | `https://agentpress.com.br/press/v1/checkin` | Where the check-in is sent. Set it to your own endpoint, or turn the check-in off. It must be `https` with no `user:password` (`http` only for `localhost`, `127.0.0.1`, `[::1]`). An invalid value turns the check-in off with one warning. Redirects are refused. | `packages/core/src/checkin.js` |

## Local-only switches

Never set these outside a development machine.

| Name | Default | What it does | Read in |
|---|---|---|---|
| `PRESS_DEMO` | off | `1` mounts the fake business API at `/press/demo-api` and allows private URLs in the global policy on first boot. `pnpm dev` and `pnpm offline` set it; `pnpm start` does not. | `packages/core/src/index.js`, `plugins/demo_business_api/index.js`, `scripts/dev.mjs` |
| `PRESS_AUTH_DISABLED` | off | `1` lets requests from this machine act as the first platform admin without a token. Ignored (with a warning) unless `PRESS_HOST` is loopback and `NODE_ENV` is not `production`. | `packages/core/src/http.js` |

## Scheduled jobs

| Name | Default | What it does | Read in |
|---|---|---|---|
| `CRON_SECRET` | none | Bearer secret for `GET /press/cron/tick` (Vercel Cron sets it). Without a secret the route answers 404 and plugins run their own timers. | `packages/core/src/http.js`, plugins `kanban`, `meetings`, `prospecting`, `tenders` |
| `PRESS_CRON_SECRET` | none | Same, for hosts that are not Vercel. `CRON_SECRET` wins. | same |
| `PRESS_CRON_BUDGET_MS` | `50000` | Time budget of one tick, clamped to 5000 to 240000. | `packages/core/src/http.js` |

## Embeddings (semantic search)

Embeddings are built in: with nothing set, a multilingual model runs inside the server and is
downloaded once into `<PRESS_DATA_DIR>/models`. With `EMBED_API_KEY` set, an external
OpenAI-compatible `/embeddings` API is used instead.

| Name | Default | What it does | Read in |
|---|---|---|---|
| `EMBED_PROVIDER` | `auto` | `auto` (local, or API when `EMBED_API_KEY` is set), `local`, `api`, or `off` (also `none`, `false`, `0`: lexical search only). `pnpm test` sets `off`. | `packages/core/src/embeddings.js` |
| `EMBED_LOCAL_MODEL` | the embedder's built-in model | Model of the local embedder. | `packages/core/src/embeddings.js` |
| `EMBED_MODELS_DIR` | `<PRESS_DATA_DIR>/models` (`data/models`) | Where the local model is cached. | `packages/core/src/embeddings.js` |
| `EMBED_API_KEY` | none | Key of the external embeddings API. | `packages/core/src/embeddings.js` |
| `EMBED_BASE_URL` | `https://api.openai.com/v1` | Base URL of that API. | `packages/core/src/embeddings.js` |
| `EMBED_MODEL` | `text-embedding-3-small` | Model name sent to that API. | `packages/core/src/embeddings.js` |
| `EMBED_DIM` | the API's own | Vector dimension to request. | `packages/core/src/embeddings.js` |
| `EMBED_INPUT_TYPE` | off | `1`, `true` or `yes` sends `input_type` (needed by some providers, such as NVIDIA). | `packages/core/src/embeddings.js` |

After changing the model or the dimension, re-embed in Studio (Conhecimento, "Vetorizar o que falta").

## AI providers

A provider is on when its key is set. The list of providers and models, and the tiers, live in
`config/providers.yaml`; `pnpm providers` prints what is on. The names below come from that file.

| Name | Default | What it does | Read in |
|---|---|---|---|
| `DEEPSEEK_API_KEY` | none | Key for the DeepSeek models (native route). | `config/providers.yaml` (`apiKeyEnv`) |
| `ANTHROPIC_API_KEY` | none | Key for the Anthropic models. | same |
| `OPENAI_API_KEY` | none | Key for the OpenAI models. | same |
| `GEMINI_API_KEY` | none | Key for the Google models. | same |
| `OPENROUTER_API_KEY` | none | Key for the OpenRouter models. | same |
| `LOCAL_LLM_API_KEY` | none | Turns the local provider on (any server that speaks the OpenAI API). For Ollama any non-empty value works. | same |
| `LOCAL_LLM_BASE_URL` | `http://127.0.0.1:11434/v1` | Endpoint of the local server. | same (`${LOCAL_LLM_BASE_URL:-...}`) |
| `LOCAL_LLM_MODEL` | see the file | Model id of the local provider. | same |

The file may use `${NAME}` and `${NAME:-default}` anywhere; they are read from the environment,
then from `.env` (`packages/core/src/providers.cjs`).

## Plugin OAuth apps

A plugin that declares a `connection` finds the platform's OAuth app in this order: its own network
settings, another plugin of the same provider, then the environment.

| Name | Default | What it does | Read in |
|---|---|---|---|
| `<PROVIDER>_CLIENT_ID` | none | OAuth client id. `<PROVIDER>` is the plugin's `connection.provider` in upper case. | `packages/core/src/connections.js` |
| `<PROVIDER>_CLIENT_SECRET` | none | OAuth client secret. | same |

The product's own client (`home` in `config/product.yaml`) may take the Resend settings of the
`meetings` plugin from variables named like the setting in upper case: `RESEND_API_KEY`,
`RESEND_FROM`, `RESEND_FORWARD_TO`, `RESEND_REPLY_DOMAIN`, `RESEND_WEBHOOK_SECRET`
(`plugins/meetings/resend.js`). No other client does.

## Logs and telemetry

| Name | Default | What it does | Read in |
|---|---|---|---|
| `PRESS_LOG_FORMAT` | none | `json` also writes every telemetry record as one JSON line to stdout. | `packages/core/src/telemetry-host.js` |
| `PRESS_TELEMETRY_CONTENT` | the host default | What telemetry keeps of message content: `none`, `redacted` or `full`. Studio overrides win. | `packages/core/src/telemetry-host.js` |
| `PRESS_TELEMETRY_RETENTION_DAYS` | the host default | Days to keep telemetry. Studio overrides win. | `packages/core/src/telemetry-host.js` |

## Runtime selection (Node and Bun)

| Name | Default | What it does | Read in |
|---|---|---|---|
| `PRESS_RUNTIME` | `node` | `bun` runs the server harness with Bun. `--runtime=<x>` on `scripts/dev.mjs` wins. See [../bun.md](../bun.md). | `scripts/runtime.mjs` |
| `PRESS_BUN_BIN` | `bun` | Path of the Bun binary when `PRESS_RUNTIME=bun` runs under Node. | `scripts/dev.mjs` |
| `PRESS_NODE_BIN` | `node` | Node binary for subcommands only Node has (`--check`, `--test`) when the script itself runs on Bun. | `scripts/runtime.mjs`, `cli/lib/doctor.mjs` |

## Vercel build and function

These apply to `pnpm build:vercel` and to `scripts/vercel/handler.mjs`. See [../deployment.md](../deployment.md).

| Name | Default | What it does | Read in |
|---|---|---|---|
| `SITE_URL` | the project's production domain, else `http://localhost:3000` | Public origin of the landing page (canonical URL, sitemap). Used only by a product that has `apps/site`. | `scripts/vercel/build.mjs` |
| `VERCEL_PROJECT_PRODUCTION_URL` | set by Vercel | Fallback for `SITE_URL`. | `scripts/vercel/build.mjs` |
| `VERCEL_URL` | set by Vercel | Second fallback for `SITE_URL`. | `scripts/vercel/build.mjs` |
| `PRESS_MAX_DURATION` | `300` | Maximum duration in seconds of the function; it bounds one chat turn. | `scripts/vercel/build.mjs` |
| `PRESS_INTERNAL_PORT` | `3787` | Port of the server process the function starts and proxies to. | `scripts/vercel/handler.mjs` |
| `PRESS_TMP` | `/tmp` | Writable folder of the function. | `scripts/vercel/handler.mjs` |
| `PRESS_NATIVE_REQUIRE_BUILTIN` | off | `1` skips the `--expose-internals` shim and uses the harness' native lookup. | `scripts/vercel/handler.mjs` |
| `PRESS_TRACE_OUT` | none | File where `scripts/vercel/trace-hook.mjs` records the modules a run loads. Build tooling only. | `scripts/vercel/trace-hook.mjs` |

The function forces `PRESS_HOST=127.0.0.1`, `PRESS_TRUST_PROXY=1` and `NODE_ENV=production`, and
removes `PRESS_DEMO` and `PRESS_AUTH_DISABLED` before it starts the server.

## Tests

| Name | Default | What it does | Read in |
|---|---|---|---|
| `TEST_DATABASE_URL` | `postgresql://press:press@localhost:5432/press_test` | Database of `pnpm test`. Some tests drop and recreate tables: never point it at data you keep. | `scripts/test.mjs` |
| `PRESS_TEST_DATABASE_URL` | `TEST_DATABASE_URL` | Same value, for tests that read this name. | `scripts/test.mjs` |

`pnpm test` also sets `EMBED_PROVIDER=off` unless you set it.

## Command line

`NO_COLOR`, `FORCE_COLOR` and `TERM=dumb` control colour in the `agentpress` CLI (`cli/lib/ui.mjs`):
`NO_COLOR` or `TERM=dumb` turn colour off, `FORCE_COLOR` (other than `0`) turns it on. See [../cli.md](../cli.md).

## Generic variables the test ignores

`NODE_ENV` is read by the core (`PRESS_AUTH_DISABLED` is ignored when it is `production`) and by the
Vercel function, which sets it. It is a Node convention, not a platform setting, so the test keeps it
in an allowlist.

## Host row keys (`press-core`)

The `press-core` row in `profiles/press/cordis.patch.yml` takes these keys (schema `Config` in
`packages/core/src/index.js`). A key you leave out takes the default.

| Key | Default | What it does |
|---|---|---|
| `staticRoot` | `./apps` | Folder with the Studio (`studio/`) and chat (`web/`) pages. |
| `pluginDirs` | `['./plugins']` | Folders scanned for plugins. A folder starting with `_` is skipped. |
| `blueprintsDir` | `./blueprints` | Blueprints seeded on first boot, one client each. |
| `llmMode` | `auto` | `auto`, `online`, `deepseek` or `offline`. With `auto`, `PRESS_LLM_MODE` decides. |
| `providersFile` | `./config/providers.yaml` | Providers and models. |
| `idleMinutes` | `15` | Minutes of silence after which a conversation starts a fresh agent session. |
| `historyTurns` | `6` | Past turns of the conversation carried into a fresh session. |
| `killFile` | `./KILL` | While this file exists the platform is paused: tools refuse to run and `/press/health` reports `killSwitch: true`. |
| `publicUrl` | `http://127.0.0.1:8787` | Public origin. The profile sets it from `PRESS_PUBLIC_URL`. |
| `adminTokenFile` | `./data/admin-token.txt` | Where the first admin token is written. The profile sets it from `PRESS_DATA_DIR`. |
| `disabledPlugins` | `[]` | Plugin folder names that are not loaded. |
| `trustProxy` | `false` | Same as `PRESS_TRUST_PROXY=1`. |
| `chatPerMinutePerIp` | `20` | Public chat messages per minute per client address. |
| `chatPerMinutePerVisitor` | `10` | Public chat messages per minute per visitor id in one client. |
| `maxConcurrentTurnsPerTenant` | `8` | Turns in flight at once per client; more answers 503 with `retry-after: 5`. |
| `maxConcurrentTurns` | `64` | Turns in flight at once in the whole process. |

Limits are in memory and per process. Behind several replicas, put the same limits in the load
balancer. Other in-process limits that are not configurable: login attempts (10 per minute per
address and 10 per minute per e-mail, plus the `PRESS_LOCKOUT_FAILS` lockout), failed token checks
(30 per minute per address) and public read routes (120 per minute per address). See
`packages/core/src/http.js`.
