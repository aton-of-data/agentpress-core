# Tutorial 4: run it in Docker

You will build the image from the `Dockerfile`, start it with the compose file, check its health,
sign in, back up the database and restore it. The result is a way to run AgentPress on one machine
without a Node install.

What was checked when this page was written: the image built from the `Dockerfile`, and a container
from it started on a fresh database, answered `/press/health` and a chat turn, and kept `/app/data`
on a volume. The backup and restore commands ran against a Postgres container. The exact
`docker compose --profile app up` command was read from `docker-compose.yml` and its configuration
was rendered with `docker compose config`, but it was not started end to end, because a compose
project of the same name was already running on the machine.

Limits: the compose `app` service is for trying the image on one machine. It is not a production
setup. The image has no model key and no TLS. For real clients, read
[deployment.md](../deployment.md).

## What you will have at the end

- AgentPress and its Postgres running in two containers on your machine, started with one command.
- A health check that answers `"ready":true`, and Studio signed in at `http://127.0.0.1:8787/press/studio/`.
- A backup file of the database and a restore of it into a second database, to prove the backup works.

## Before you start

- Docker with the compose plugin (`docker compose version` works). The compose file uses the image
  `pgvector/pgvector:pg17`, which Docker downloads.
- The repository checked out ([Tutorial 1](01-first-run.md), step 1). You do not need Node or pnpm
  for this tutorial: the image has its own.
- Ports `8787` and `5432` free on the host. Stop a local Postgres, or the compose Postgres from
  Tutorial 1, if it holds `5432`: `docker compose stop postgres` stops the latter.
- Disk and network for the build. It installs the production dependencies, including native
  packages.

## 1. Prepare `.env`

The `app` service reads `.env` when it exists.

```bash
cp .env.example .env
```

If `.env` already exists from Tutorial 1, keep it and change it as below.

`.env` may keep `PRESS_HOST=127.0.0.1`. Inside a container a loopback address cannot be reached
from your machine, so the image ignores it and binds the container's own address. Compose also
clears it for the `app` service. Set `PRESS_HOST` only to bind a specific non-loopback address.

Add the administrator and, if you have one, a provider key. Edit `.env` or append:

```bash
printf 'PRESS_ADMIN_EMAIL=admin@example.com\nPRESS_ADMIN_PASSWORD=change-me-please-1\n' >> .env
```

The password needs at least 10 characters. Use your own. Put a provider key in `.env` too, for
example `DEEPSEEK_API_KEY=...`, or leave it empty to run offline. `DATABASE_URL` in `.env` does not
matter here: compose sets it to the compose Postgres for the `app` service, and compose environment
wins over `env_file`.

The variables most used with Docker:

| Variable | What it does |
|---|---|
| `DATABASE_URL` | Required. Set by compose to `postgresql://press:press@postgres:5432/press`. With `docker run`, you set it. `localhost` there means the container itself. |
| `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` | A provider key turns that provider on. No key: offline mode. |
| `PRESS_ADMIN_EMAIL`, `PRESS_ADMIN_PASSWORD` | The Studio administrator, applied while the account has no password. |
| `PRESS_PUBLIC_URL` | The public origin, used in chat links and OAuth callbacks. Set it to your HTTPS address behind a proxy. |
| `PRESS_PORT` | The port inside the container. The image sets `8787`. |
| `PRESS_HOST` | Leave unset in a container; a loopback value is ignored. |
| `PRESS_TRUST_PROXY` | Set to `1` only behind a reverse proxy you control. Rate limits key on the address it sets. |
| `PRESS_LICENSE_KEY` | A licence key for Enterprise: [editions.md](../editions.md). |
| `EMBED_PROVIDER` | `off` skips the embedding model download. Knowledge search is then lexical. |

Never set `PRESS_DEMO` or `PRESS_AUTH_DISABLED` in a deployment. The full list is in
[reference/configuration.md](../reference/configuration.md).

## 2. Build and start

```bash
docker compose --profile app up --build -d
```

The command builds the image, starts Postgres with pgvector, waits until it is healthy, then starts
the app. The first build takes a while, because it installs dependencies and downloads native
binaries. `-d` returns the terminal when both containers are up.

Without `--profile app`, compose starts nothing of the app: `docker compose up -d postgres` starts
only the database.

## 3. Check it worked

```bash
docker compose ps
```

You should see two services, `postgres` and `app`. `app` shows `starting` until its first health check
passes, then `healthy`. Failures only count after a 60 second start period. Then:

```bash
curl -s http://127.0.0.1:8787/press/health
```

Expect JSON with `"ok":true`, `"ready":true`, `"db":true` and `"store":"postgres"`. With no provider
key it also shows `"llmMode":"offline"`. Health returns `503` when the database is unreachable.

The container writes little to its log. Use the health route to know that it is up, and
`docker compose logs app` when something fails.

## 4. Sign in and use it

Open `http://127.0.0.1:8787/press/studio/` and sign in with the e-mail and password from `.env`.

![Studio sign-in screen](../images/studio/en/login.webp)

The `starter` client is seeded on the first start, so `http://127.0.0.1:8787/c/starter` answers a chat
(the container has no `PRESS_DEMO`, so the demo API is not mounted). To add your own client, import a
blueprint in Studio: [Tutorial 3](03-first-blueprint.md).

In *Network configuration → Models and providers*, a provider with a key in `.env` shows as on. With no
key, none is on and the answers quote the knowledge base.

![Models and providers in Studio](../images/studio/en/global-models.webp)

The first start downloads the embedding model into `/app/data/models`. That is why `/app/data` is a
volume. Set `EMBED_PROVIDER=off` in `.env` to skip it.

## 5. Know where the data is

| What | Where | Lost when |
|---|---|---|
| Clients, users, versions, conversations, runs, audit, knowledge, telemetry | Postgres, volume `pg_data` | you run `docker compose down -v` |
| Embedding model cache, dsh session logs, first-admin token file | `/app/data`, volume `app_data` | `down -v` |
| Harness storage | `/app/storages`, volume `app_storages` | `down -v` |

Conversations are in Postgres. The files under `/app/data/sessions` are not needed to restore service.

## 6. Back up and restore

Back up Postgres. This is the platform's state.

```bash
mkdir -p backups
docker compose exec -T postgres pg_dump -U press -Fc press > backups/press-$(date +%F).dump
```

Restore into a new database, to check the file without touching the live one:

```bash
docker compose exec -T postgres createdb -U press press_restore
docker compose exec -T postgres pg_restore -U press -d press_restore --no-owner < backups/press-$(date +%F).dump
docker compose exec -T postgres psql -U press -d press_restore -c "select slug from press_tenants"
```

You should see the slugs of your clients. To replace the live database, stop the app first
(`docker compose --profile app stop app`), then restore into `press` with `--clean --if-exists`, and
start the app again. Test a restore before you need one. On a managed Postgres, use the provider's
point-in-time restore instead.

## 7. Upgrade

Back up first. Then pull the new code and rebuild:

```bash
git pull
docker compose --profile app up --build -d
```

A new release applies its schema migrations when it starts. Do not run an older release on an
upgraded database: it logs the error, `/press/health` reports `ready: false` and `bootFailed: true`, and
nothing is served. To go back, restore the backup.

## 8. Stop

```bash
docker compose --profile app stop      # stop, keep everything
docker compose --profile app down      # remove the containers, keep the volumes
docker compose --profile app down -v   # remove the volumes too: deletes all data
```

## Running the image without compose

The `Dockerfile` header shows the same thing for your own Postgres:

```bash
docker build -t agentpress .
docker run -d --name agentpress --env-file .env -p 8787:8787 \
  -v agentpress_data:/app/data -v agentpress_storages:/app/storages agentpress
```

`.env` must then hold a `DATABASE_URL` that the container can reach, for a Postgres with the
`vector` extension. A loopback `PRESS_HOST` is ignored, as above. `.dockerignore` keeps `.env` out of the image, so
you pass it at run time.

## What you learned

- One image runs the whole platform. Postgres is separate.
- Compose starts both with `--profile app`, and sets the database URL for you.
- State is in Postgres and in two volumes. A backup is a `pg_dump`.
- The container binds its own address; a loopback `PRESS_HOST` is ignored.

## If something goes wrong

| Symptom | Cause and fix |
|---|---|
| `port is already allocated` for `5432` or `8787` | Another process holds the port. Stop it, or change the left side of `ports:` in `docker-compose.yml`. |
| `curl` gets no answer, but `docker compose ps` says `healthy` | `PRESS_HOST` in `.env` names an address other than the container's. Remove it and run `docker compose --profile app up -d` again. |
| `app` stays `starting` | The platform has not reported healthy yet. Read `docker compose logs app`. |
| `app` restarts in a loop | Read `docker compose logs app`. A usual cause is a `DATABASE_URL` it cannot reach, or a database newer than the code. |
| `DATABASE_URL (or POSTGRES_URL) is required` in the log | You ran the image alone and passed no URL. Add `--env-file .env` with a `DATABASE_URL`. |
| Cannot connect to `localhost:5432` from the app | Inside a container, `localhost` is the container. Use the service name `postgres` in compose, or the host's address with `docker run`. |
| Sign-in fails | The password is applied while the account has none. Set `PRESS_ADMIN_PASSWORD_RESET=1` once, restart, and remove it. |
| `permission denied` writing `/app/data` | The mounted folder is not writable by the `node` user. Use a named volume, or `chown` the folder to uid 1000. |
| The first start is slow | The embedding model downloads once. Set `EMBED_PROVIDER=off` to skip it. |

## Next steps

- [deployment.md](../deployment.md): TLS proxy, systemd, Vercel with Neon, tuning, the kill switch
- [security.md](../security.md): what the operator must provide
- [observability.md](../observability.md): logs, traces and alerts
- [Tutorial 5: turn on Enterprise features](05-enterprise.md)
- [Configuration reference](../reference/configuration.md)
