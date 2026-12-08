# Tutorial 1: your first run

You will clone the repository, start the platform with no model key, sign in to Studio and talk
to the sample client. At the end you will know where the pieces are and how to add a real model.

Other languages: [Português](https://github.com/aton-of-data/agentpress-core/blob/main/docs/pt-BR/tutorials/01-first-run.md) · [Español](https://github.com/aton-of-data/agentpress-core/blob/main/docs/es/tutorials/01-first-run.md)

Would you rather have a coding agent do all of this? See [ai-assisted-setup.md](../ai-assisted-setup.md).

This tutorial uses a clone of this repository and its sample client `starter`. In a project made with
`npx agentpress-core new my-app`, the steps are the same, but the client is your project's slug
(`/c/my-app`, `"site": "my-app"`), and its knowledge is one placeholder document until you add yours.

Both use the database in `DATABASE_URL`, which `.env.example` sets to `press` on the local Postgres. If
that Postgres already holds another project's `press` database, set `DATABASE_URL` to a new one first.

This is a tutorial: follow the steps in order. For the reasons behind them, see
[architecture.md](../architecture.md).

## What you will have at the end

- AgentPress running on your computer at `http://127.0.0.1:8787`, with no model key.
- You signed in to Studio, the admin screen, and read one conversation and its trace.
- A reply from the sample client `starter`, from the chat page and from the command line.
- A way to turn on a real model later by adding one key.

## Before you start

- Node 24 (recommended), or Node `^22.19` (22.19 or later 22.x). The `engines` field of `package.json` is
  `^22.19.0 || >=24.0.0`, so Node 23 and earlier 22.x releases do not work. The repository pins `22.23.3` in `.nvmrc`. On Node 22,
  `pnpm install` warns that the harness wants Node 24.9 or later: CI runs the suite on 22.19, 24 and 26,
  so the warning is expected.
- pnpm 12. The repository sets `packageManager` to `pnpm@12.23.0`. If `pnpm --version` fails, run `corepack enable` (Node 24 and older) or `npm i -g pnpm`
  (Node 25 and later ship without corepack).
- Docker, to start the local Postgres. Without Docker, any Postgres with the `vector` extension works:
  set `DATABASE_URL` to it and skip the Docker part of step 3.
- Port `8787` free, and port `5432` free or already served by that Postgres.
- Disk and network for one download: the first start fetches a multilingual embedding model of about
  130 MB into `data/models`. To skip it, start with `EMBED_PROVIDER=off`. Knowledge search is then
  lexical only.

No model key is needed in this tutorial.

## 1. Get the code

```bash
git clone https://github.com/aton-of-data/agentpress-core.git
cd agentpress-core
nvm use
```

`nvm use` reads `.nvmrc`. If you use another version manager, install Node 22.19 or later.

## 2. Choose how you will sign in

Studio signs in with an e-mail and a password. Set them before the first start. The platform creates
the administrator from them on an empty database.

```bash
cp .env.example .env
printf 'PRESS_ADMIN_EMAIL=admin@example.com\nPRESS_ADMIN_PASSWORD=change-me-please-1\n' >> .env
```

The password needs at least 10 characters. These two lines are for a local machine. Do not reuse
them anywhere else.

Without them, the platform creates an administrator and an access token instead, and writes the token
to `data/admin-token.txt`. You then sign in to Studio with that token.

## 3. Start the platform without a model

```bash
pnpm offline
```

On the first run the script:

1. Installs dependencies (`pnpm install`) because `node_modules` is missing.
2. Creates `.env` from `.env.example` if it does not exist. You made it in step 2.
3. Checks whether something listens on the port of `DATABASE_URL`. If not, and the URL points to
   `localhost`, it runs `docker compose up -d --wait postgres`.
4. Prints the providers and which have a key. Without keys, each one shows `set <KEY_NAME>`.
5. Starts the harness with the `press` profile.

When it is ready you see a block like this (the order and wording of the provider lines can differ):

```text
AgentPress Core  offline demo mode
  offline: no model calls; answers quote the knowledge base.

  Studio  http://127.0.0.1:8787/press/studio/
  Token   <the first-admin token>
  Chat    http://127.0.0.1:8787/c/starter
  Ctrl+C to stop
```

The line after the Studio address depends on the state. With a new token it reads `Token` and the
token. If you set `PRESS_ADMIN_EMAIL` and `PRESS_ADMIN_PASSWORD` in step 2, no token is created and it
reads `Sign in  <email> with PRESS_ADMIN_PASSWORD`. If the database already has users it reads
`no new token: the database already has users`.

Leave this terminal running. Open a second terminal in the same folder for the next steps.

## 4. Check it worked

```bash
curl -s http://127.0.0.1:8787/press/health
```

You should see one line of JSON that includes `"ok":true`, `"ready":true`, `"db":true`,
`"store":"postgres"` and `"llmMode":"offline"`. If `ready` is `false`, the boot chain is still
running (admin, plugins, seed). Wait a few seconds and run it again. If `db` is `false`, Postgres is
not reachable: see "If something goes wrong".

The second check is Studio: step 5 must end with the client `starter` in the overview, and step 6 with
an answer in the chat.

## 5. Sign in to Studio

Open `http://127.0.0.1:8787/press/studio/`. Sign in with the e-mail and password from step 2.

![Studio sign-in screen](https://raw.githubusercontent.com/aton-of-data/agentpress-core/main/docs/images/studio/en/login.webp)

Studio is written in Portuguese. The language selector in the sidebar and on the sign-in screen
switches it to English or Spanish. The names below use the English labels where the catalog has one,
with the Portuguese name in parentheses.

You should see the overview (*Visão geral*) with one client, `starter`. It comes from
`blueprints/starter.yaml`, which seeds an empty database on the first boot. (The picture also shows
the example clients imported for the screenshots.)

![The overview with the list of clients](https://raw.githubusercontent.com/aton-of-data/agentpress-core/main/docs/images/studio/en/clients.webp)

## 6. Talk to the client

Open `http://127.0.0.1:8787/c/starter`. This is the public chat page of the client. Click a starter
button or type:

```text
What is a blueprint?
```

![The public chat page answering](https://raw.githubusercontent.com/aton-of-data/agentpress-core/main/docs/images/studio/en/chat.webp)

With no model, the answer is built from the knowledge base: the lines of the best passage that share
words with the question (a list when there are several short ones), then a `Source:` line with the
document's title and the other documents it also found. The exact words depend on the search, so yours
can differ from this description.

Try the same from the command line. This calls the public chat API and streams the answer:

```bash
curl -s -N -X POST http://127.0.0.1:8787/press/v1/chat \
  -H 'content-type: application/json' \
  -d '{"site":"starter","visitor":"visitor-first-run-1","text":"What is a blueprint?"}'
```

The response is a stream of server-sent events. Expect, in this order:

- an `agent` event that names the agent (`support`) and the model `offline`,
- a `tool` event for `knowledge_search`,
- a `delta` event with the answer text,
- a `done` event with `"status":"completed"`, the route, token counts, cost `0` and the version `v1`.

The `visitor` value is a made-up id for one anonymous visitor. It must be 16 to 64 characters from
`A-Z`, `a-z`, `0-9`, `_` and `-`. The chat page draws 128 random bits for it. Use a new value to
start a new conversation.

## 7. Look at what was recorded

In Studio, open the client, then *Conversas* (Conversations) to read the thread.

![The conversation in the inbox](https://raw.githubusercontent.com/aton-of-data/agentpress-core/main/docs/images/studio/en/conversations.webp)

Open *Observabilidade* (Observability) to see the trace of the turn: the route, the tool call, the
timings and the cost. The run id in the `done` event is the trace id.

![The observability dashboard](https://raw.githubusercontent.com/aton-of-data/agentpress-core/main/docs/images/studio/en/observability.webp)

## 8. Add a real model (optional)

Edit `.env` and set one provider key, for example:

```text
DEEPSEEK_API_KEY=your-key-here
```

Stop the server with Ctrl+C. Check what is on, then start in demo mode:

```bash
pnpm providers
pnpm dev
```

`pnpm providers` lists each provider and the model each tier resolves to. `pnpm dev` is `pnpm offline`
without the forced offline mode: it uses a model when any provider has a key. The same chat now
calls the model. Costs show per turn in the trace.

The full list of provider variables is in `.env.example`. The catalog is `config/providers.yaml`.

## 9. Stop and clean up

Press Ctrl+C in the first terminal. Postgres keeps running in Docker. To stop it:

```bash
docker compose stop postgres
```

Your data stays in the `pg_data` volume. `docker compose down -v` deletes it.

## What you learned

- `pnpm offline` and `pnpm dev` start one Node process that serves Studio, the chat and the API.
- All state is in Postgres. The `starter` client was seeded from a YAML file on the first boot.
- With no key, answers quote the knowledge base. With a key, a model answers.
- Every turn leaves a trace.

## If something goes wrong

The first column quotes what the code prints.

| Symptom | Cause and fix |
|---|---|
| `Node ... is too old` | The script needs Node 22.19 or later. Run `nvm install && nvm use`. |
| `pnpm install failed` | Install pnpm with `corepack enable` or `npm i -g pnpm`, then run `pnpm offline` again. |
| `DATABASE_URL is not set` | `.env` has no `DATABASE_URL`. Copy it from `.env.example`, which sets `postgresql://press:press@localhost:5432/press`. |
| `docker compose could not start Postgres` | Docker is not running, or port `5432` is taken by another Postgres. Start Docker, or stop the other server, or point `DATABASE_URL` at it. |
| `EADDRINUSE` and `address already in use 127.0.0.1:8787` | Another process uses the port. Start with `PRESS_PORT=8790 pnpm offline`. The banner shows the new port. If you see the banner but the startup failed, the health probe answered from the other process. Read the lines above it. |
| Studio sign-in fails with the password you set | The administrator password is applied only while the account has none. To set it again, start once with `PRESS_ADMIN_PASSWORD_RESET=1` in `.env`. |
| The banner shows no token | If it says `Sign in`, you set the email and password: use them. If it says `no new token`, the database already has users: sign in, or set `PRESS_ADMIN_TOKEN`. A token is created only when the database has no users. If a write failed, the log has a line that starts `press: could not write`. |
| Chat page says the assistant was not found | The client is not seeded. `blueprints/*.yaml` seeds only an empty database. Look at the overview in Studio for the clients you have. |
| `e-mail ou senha incorretos` | The e-mail or the password is wrong (the message is in Portuguese in every Studio language). Use the pair from step 2. |
| `429`, `tentativas demais; aguarde um minuto` | More than 10 sign-in attempts a minute from your address, or for one account. Wait a minute. After 20 failures for one account in 15 minutes the answer is `muitas tentativas para esta conta; aguarde 15 minutos`. |
| First start is slow | The embedding model downloads once into `data/models`. Set `EMBED_PROVIDER=off` to skip it. |
| `database schema is at version N, this platform knows up to M: upgrade the platform, do not downgrade` | The database was used by a newer release. The process stays up but `/press/health` reports `bootFailed: true`. Upgrade the code. Do not downgrade. |

## Next steps

- [Studio, screen by screen](https://github.com/aton-of-data/agentpress-core/blob/main/docs/studio-guide.md): what each screen does, with pictures
- [Tutorial 2: your first plugin](02-first-plugin.md)
- [Tutorial 3: your first blueprint](03-first-blueprint.md)
- [Tutorial 5: turn on Enterprise features](05-enterprise.md)
- [Studio: running clients day to day](../studio.md)
- [Configuration reference](../reference/configuration.md)
