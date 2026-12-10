# Deploying for real clients

## Checklist

- [ ] Node 22.19+ (`.nvmrc`), `pnpm install --frozen-lockfile`, `pnpm test` green.
- [ ] `.env` from `.env.example`: `DEEPSEEK_API_KEY`, `PRESS_PUBLIC_URL` (https), nothing else.
- [ ] `PRESS_DEMO` unset. Remove the demo blueprints from `blueprints/` (or seed only yours).
- [ ] Process bound to `127.0.0.1` behind a TLS reverse proxy; `PRESS_TRUST_PROXY=1`.
- [ ] Outbound traffic: metadata address blocked; ideally an allowlisting egress proxy.
- [ ] First admin token stored in a password manager; `data/admin-token.txt` deleted.
- [ ] Global policy reviewed in Studio: allowed models, budget ceiling, egress allowlist.
- [ ] Prices in `packages/core/src/runtime.js` (`DEFAULT_PRICING`) checked against
      DeepSeek's current price page, or set in Studio (PUT `/press/api/global/pricing`).
- [ ] `DATABASE_URL` (or `POSTGRES_URL`) set: required, the process refuses to start
      without it. Everything (clients, versions, users, conversations, runs, audit,
      knowledge, telemetry) lives in Postgres. Managed: Neon / Vercel Postgres, Supabase,
      RDS, Cloud SQL, with the `vector` extension; use the pooled URL. Set `EMBED_*` for
      semantic knowledge search ([knowledge.md](knowledge.md)).
- [ ] Release review decided: turn on *Exigir revisão* in the network limits if no version
      should reach customers without an approver ([studio.md](studio.md)).
- [ ] Backups scheduled and a restore tested (`pg_dump`, or your provider's point-in-time
      restore).
- [ ] A supervisor restarts the process; health check on `/press/health` (`cacheSync: true` when
      running more than one replica).

## Running it

One process is the simple default. Several replicas on one database are supported for the
cached state (clients, rollouts, settings, plugins follow each other over LISTEN/NOTIFY), but
route each client to one replica (sticky by `/c/<slug>` or webhook path), because conversation
locks and rate limits are per process ([architecture.md](architecture.md#scaling-limits-read-before-growing)).
Behind a transaction pooler (PgBouncer, Neon pooled URL) LISTEN does not work: set
`PRESS_LISTEN_URL` to a direct URL (Neon/Vercel's `DATABASE_URL_UNPOOLED` is picked up on its own).
Check `cacheSync: true` on `/press/health`.

```ini
# /etc/systemd/system/agentpress.service
[Unit]
Description=AgentPress
After=network-online.target

[Service]
WorkingDirectory=/srv/agentpress
EnvironmentFile=/srv/agentpress/.env
Environment=DSH_HOME=/srv/agentpress
ExecStart=/srv/agentpress/node_modules/.bin/dsh --profile press
Restart=always
User=agentpress
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/srv/agentpress/data
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

Reverse proxy (Caddy): SSE needs buffering off and long timeouts.

```
agents.example.com {
  reverse_proxy 127.0.0.1:8787 {
    flush_interval -1
    transport http { read_timeout 5m }
  }
}
```

## Health and the kill switch

`GET /press/health` → `200 { ok, ready, bootFailed, db, store, cacheSync, knowledge, killSwitch, llmMode, liveSessions, turnsInFlight }`
(`store` is `postgres`), `503` when the database is unreachable. `ok` is false while the kill switch is on.

Telemetry does not stop when Postgres is down. Records wait in a bounded buffer and are written when
Postgres returns. A long outage can lose records beyond the buffer's bound.

`touch /srv/agentpress/KILL` stops every turn and tool call immediately; `rm` resumes.

## Backups

Postgres: `pg_dump "$DATABASE_URL" -Fc -f backups/press-$(date +%F).dump`, or the managed
provider's point-in-time restore (Neon, Supabase, RDS). All `press_*` tables are the platform.

`data/sessions/` holds dsh session logs (one directory per agent session). They are not
needed to restore service: conversations live in Postgres. Delete directories older
than your retention period:

```bash
find data/sessions -mindepth 2 -maxdepth 2 -type d -mtime +30 -exec rm -rf {} +
```

## Tuning

`press-core` config in `profiles/press/cordis.patch.yml` (a patch replaces the whole
`config` block, so repeat every key you keep):

| Key | Default | Meaning |
|---|---|---|
| `chatPerMinutePerIp` | 20 | public chat messages per IP per minute |
| `chatPerMinutePerVisitor` | 10 | per visitor per minute |
| `maxConcurrentTurnsPerTenant` | 8 | turns in flight per client (`503` beyond) |
| `maxConcurrentTurns` | 64 | turns in flight in the process |
| `idleMinutes` | 15 | idle agent sessions are disposed after this |
| `historyTurns` | 6 | open tail replayed into a fresh session still inside the idle window (not after a pause) |
| `trustProxy` | false | same as `PRESS_TRUST_PROXY=1` |

## Erasing one person's data

Until there is an endpoint, by conversation (find it in Studio → Conversas):

```sql
DELETE FROM press_leads WHERE tenant_id = :tid AND conversation_id = :cid;
DELETE FROM press_conversations WHERE tenant_id = :tid AND id = :cid;
```

Deleting the conversation also deletes its messages and memory summaries (`ON DELETE CASCADE`).
Leads have no foreign key, so the first statement is needed. `press_runs` and `press_agent_sessions`
keep the conversation id but not the message text.

## Upgrading the platform

Take a backup first. A new release applies its schema migrations when it starts. Do not run an older release on an upgraded database: the process stays up and logs the error, but `/press/health` answers `503` with `ready: false` and `bootFailed: true`, and nothing is served. See [system](system.md#schema-and-migrations).

## Upgrading the harness

`@deepseek-ai/dsh` is a developer preview. Pin exact versions (as `package.json` does),
bump all `@deepseek-ai/*` together, then run `pnpm dump-config` and `pnpm test` and a
playground conversation per client before deploying.

## Where it can run

Two supported paths:

- **Vercel + Neon** (below): Studio and chat assets (and a product's own static site, if it has one) on Vercel's CDN; the host
  runs inside one Vercel Function with Fluid compute; everything durable in Neon Postgres.
- **A long-running process** (on-premise, VM, container platform, Kubernetes): the systemd
  unit above, behind a TLS proxy.

The server runs on Node. Bun runs the tooling but not the server yet: see [bun.md](bun.md).

## Docker

The `Dockerfile` builds the long-running process: Node 22, pnpm from `packageManager`,
`pnpm install --frozen-lockfile --prod`, run as the `node` user. Postgres is not in the image.

```bash
docker build -t agentpress .
docker run -d --name agentpress --env-file .env -p 8787:8787 \
  -v agentpress_data:/app/data -v agentpress_storages:/app/storages agentpress
```

- `.env` must set `DATABASE_URL` (a Postgres with the `vector` extension, reachable from the
  container) and a provider key. `.dockerignore` keeps `.env*` out of the image: pass them at run time.
  `localhost` in `DATABASE_URL` is the container itself, not your machine.
- The harness refuses to bind `0.0.0.0`. The start command binds the container's own IPv4
  address. Set `PRESS_HOST` to bind another one; a loopback value (`127.0.0.1` from `.env.example`) is
  ignored, because inside a container it cannot be reached from the host. Publish the port with `-p`, and put a TLS proxy in front.
- `/app/data` holds the admin token file and the embeddings model cache. `/app/storages` holds the
  harness storage. Keep both on volumes, or a new container starts empty. Conversations are in Postgres.
- The image health check calls `/press/health` and passes on `200` (see above).
- Local try-out with the compose Postgres: `docker compose --profile app up --build`. It starts
  `postgres` and `app` (port 8787, `.env` read when present, `DATABASE_URL` set to the compose
  database). `docker compose up -d postgres` still starts only Postgres.

Limits: one process per container, with the replica rules in "Running it". The compose `app`
service is for trying the image, not for production. The image has no model key and no TLS.

## Vercel + Neon

`vercel.json` installs hoisted (`pnpm install --config.node-linker=hoisted`) and runs
`node scripts/vercel/build.mjs`, which writes `.vercel/output` (Build Output API). The map of that
artifact is [system.md](system.md). The build drops `docs/`, every `*.md`, and the coding-agent
directories (`.claude`, `.cursor`, `.agents`, `.codex`), then exits if any of those paths are present
in the output. `.vercelignore` keeps the same paths out of the upload. Client blueprints
(`blueprints/*.yaml`) and eval suites (`evals/*.evals.yaml`) stay: managed blueprints read them on boot.

| Path | Served by |
|---|---|
| `/` and the rest of a product's own site | CDN, only when the product has an `apps/site` |
| `/press/studio/` | CDN (Studio files) |
| `/c/<slug>` | CDN (chat page); its API calls go to the function |
| `/press/api/*`, `/press/v1/*`, `/press/health`, `/press/channels/*` | the `press-host` function |

The function (`scripts/vercel/handler.mjs`) starts the dsh host as a child process on its
first request (about a second), then proxies every request to it, streaming included. With
Fluid compute one instance serves many requests and stays warm. The bundle holds only the
packages the host loads (`scripts/vercel/runtime-packages.json`, produced from a traced run
with `scripts/vercel/trace-hook.mjs`; the build fails above 240 MB).

**The short way: one command, from an empty folder.**

```bash
npx agentpress-core setup
```

In six numbered steps it:

1. creates the project in the folder (the same generator and defaults as `agentpress new`, no question
   asked: language pt-BR when the system speaks Portuguese, else en; the time zone of the computer).
   It starts with no client: Studio opens on the client list with **Novo cliente**, so the free
   edition's 3 clients are all yours (`agentpress new` instead writes a starter client).
   In a folder that is not empty it uses `./agentpress`. Inside an existing project it skips this.
2. checks the Vercel login. Not logged in, it runs `vercel login`, which you confirm in the browser:
   the only human step. Without a terminal (CI, an agent) it stops and says to run `vercel login` first.
3. links the folder to a Vercel project (created when missing; `--name` picks the name);
4. creates the Neon database through Vercel's Neon integration (`--region`, default `gru1`);
5. sends `PRESS_SECRET` (only when absent: never rotated) and a one-time `PRESS_SETUP_CODE` (192 bits,
   valid 72 hours) to Vercel as sensitive production variables, values on stdin, never printed or
   written to a file;
6. deploys to production, then sets `PRESS_PUBLIC_URL` to the project's production address (never a
   per-deployment URL) and deploys once more.

It prints only the first-access link and one sentence: *Abra o link, crie sua conta e cole a chave da IA
em Modelos e provedores.* You create your administrator account in Studio and paste your provider's API
key in **Modelos e provedores**. No `.env` and no variable to type. The keys saved there are stored
encrypted with `PRESS_SECRET`; a variable in the environment (`DEEPSEEK_API_KEY`, …) always wins over a
saved key. Every error is one sentence that says what to do.

Run it again at any time, in the same folder: what is done is kept (project, link, database, secret) and
nothing is redeployed when nothing changed. While the administrator account does not exist yet, a run
makes a new first-access code (the old one stops working: Vercel never shows a sensitive value again),
deploys and prints the new link. `--no-deploy` stops before publishing (no code is made);
`--deploy` publishes even when nothing changed; `--new-code` makes a new code even when the account seems
to exist. The Vercel CLI is the installed one when it is 68 or newer, else exactly `vercel@68.9.0` through
npx. Claude (or another agent) can run it for you once you are logged in to Vercel.

Environment (Project → Settings → Environment Variables). Only the first three are needed for the short way:

| Variable | |
|---|---|
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | set by the Neon integration (pooled + direct for LISTEN) |
| `PRESS_SETUP_CODE` | one-time code of the first-access link (`/press/studio/#/primeiro-acesso?codigo=…`): creates the first administrator in Studio, then never works again |
| `PRESS_ADMIN_EMAIL`, `PRESS_ADMIN_PASSWORD` | alternative to the first-access link: the Studio administrator (password applied on first boot) |
| `PRESS_PUBLIC_URL` | the production origin (chat links, OAuth callback). `SITE_URL` is read by the build only for a product that has its own `apps/site` |
| `PRESS_SECRET` | signs the state of plugin connections and encrypts the provider keys saved in Studio; must be the same on every instance, and changing it makes the saved keys unreadable |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | optional: the OAuth app behind **Conectar Google Agenda**, instead of saving it in Configuração da rede |
| `RESEND_API_KEY`, `RESEND_FROM`, `RESEND_REPLY_DOMAIN`, `RESEND_WEBHOOK_SECRET`, optional `RESEND_FORWARD_TO` | Resend for the product's home client only (`home` in `config/product.yaml`); other clients set theirs in Plugins → Reuniões |
| one provider key | optional: paste it in Studio instead. `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, … in the environment win over a key saved in Studio |
| `EMBED_BASE_URL`, `EMBED_API_KEY`, `EMBED_MODEL`, `EMBED_DIM` | API embeddings (the built-in ONNX model is not bundled) |

Limits to know: rate limits and conversation locks are per instance, so under heavy load
several instances apply them separately (put a WAF/edge rate limit in front if that matters);
`touch KILL` does not exist there (use Vercel's instant rollback or set `PRESS_LLM_MODE=offline`);
the function's maximum duration (300 s by default, `PRESS_MAX_DURATION`) bounds one chat turn.

```bash
vercel link
vercel integration add neon      # or Storage → Neon in the dashboard
vercel env add PRESS_SECRET --environment production --sensitive        # openssl rand -hex 32
vercel env add PRESS_SETUP_CODE --environment production --sensitive    # any random 20+ characters
vercel deploy --prod
# open https://<your-domain>/press/studio/#/primeiro-acesso?codigo=<PRESS_SETUP_CODE>
```
