---
name: agentpress-setup
description: Install, start, stop and repair an AgentPress project on this computer for a person who does not write code. Use when the user asks to install, run, open, start, restart or fix AgentPress, Studio or the chat page, says "it does not open", "it stopped working", "add my AI key", or when `agentpress doctor` or `pnpm dev` fails.
---

# Run AgentPress on this computer

You are setting up AgentPress for someone who may never have used a terminal. You run the commands.
They answer questions about their business and do the few things only they can do.

## How to work with the owner

- Speak their language and avoid jargon. Say "the database" rather than "Postgres", "the admin
  screen (Studio)" rather than "the SPA". Explain each step in one sentence before you run it.
- Ask one question at a time. Offer a default they can accept with "yes".
- Never ask them to paste a key, password or token into the chat. Keys go into `.env`, typed by
  them (step 5). If they paste one anyway, do not repeat it. Tell them to revoke it at the provider
  and create a new one.
- Run a check after every step and tell them what it printed in plain words. Do not say "done"
  before the check passes.
- Ask before you install software system-wide (Node, pnpm, Docker), and before anything that
  deletes data (`docker compose down -v`, dropping a database, deleting `data/`).
- When something fails, read the error, fix the cause, and say what you changed. Do not skip
  a check and do not edit tests or security settings to get past it.

## 1. Check the computer

Run `npx agentpress-core doctor`, in the project folder once it exists. It lists what is missing, with the fix. The usual gaps:

| Missing | Fix (ask first) |
|---|---|
| Node 22.19 or later (24 recommended) | install from nodejs.org, or `nvm install 24` if nvm is present |
| pnpm | `corepack enable` on Node 24 or older; Node 25 and later have no corepack: `npm i -g pnpm` |
| Docker | Docker Desktop. The owner installs and opens it; you cannot click through its installer |
| port 8787 busy | start with `PRESS_PORT=8790` |
| port 5432 busy | another Postgres runs there: point `DATABASE_URL` at a new database on it, or stop it |

A Postgres with the `vector` extension works without Docker: set `DATABASE_URL` to it.

## 2. Create the project (skip if `config/product.yaml` exists)

Ask for: the business name, the language of the admin screen and chat (`pt-BR`, `en` or `es`), and
which AI provider they have or want (`deepseek`, `anthropic`, `openai`, `gemini`, `openrouter`,
`local` for Ollama, or `none` to try it with no AI first). Then:

```bash
npx agentpress-core new <folder> --name "<Business name>" --language <lang> --provider <provider> --preset support --yes
```

`support` is the default set of capabilities (knowledge, lead capture, business hours, human
handoff, WhatsApp). Use `minimal` for a plain Q&A assistant, `sales` to add meetings and Google
Calendar. Plugins can be added later with `npx agentpress-core add <id>`.

`new` installs dependencies and writes `.env` with the key line left empty. Move into the folder.

## 3. Choose how the owner signs in

Before the first start, add an admin e-mail and a password of at least 10 characters to `.env`.
Ask the owner for the e-mail. For the password, add `PRESS_ADMIN_EMAIL=<their e-mail>` yourself and
have them type the password line in step 5, together with the key. If they prefer, skip this: the
first start then prints a one-time admin token, which you show them.

## 4. Start it with no AI first

```bash
pnpm offline
```

Run it in the background, or in a terminal the owner keeps open. The first start installs what is
missing, starts the database in Docker and downloads a search model of about 130 MB. Wait for the
banner with the Studio address. Then check:

```bash
curl -s http://127.0.0.1:8787/press/health
```

Expect `"ok":true`, `"ready":true` and `"db":true`. `ready:false` means it is still starting: wait
and check again.

Give the owner two links: Studio at `http://127.0.0.1:8787/press/studio/` and their chat at
`http://127.0.0.1:8787/c/<slug>` (the slug is `home` in `config/product.yaml`). With no AI key the
chat answers by quoting the knowledge base. That is expected.

## 5. Add the AI key (the owner does this part)

1. Tell them where to get a key for their provider and that it is billed by that provider.
2. Open `.env` in their text editor for them: `open -e .env` (macOS), `notepad .env` (Windows),
   `xdg-open .env` (Linux).
3. Tell them the exact line to fill, for example `ANTHROPIC_API_KEY=`, and (if you used step 3)
   to add `PRESS_ADMIN_PASSWORD=` with their password. They save and close the file.
4. Check without reading the value: `pnpm providers` shows which providers have a key.
5. Stop the server and start it with `pnpm dev`. The chat now uses the model.

Never print `.env`, never `cat` it, never commit it. It is already in `.gitignore`.

## 6. Hand over

Tell the owner, in a short list: the two links, how they sign in, how to start it next time
(open the folder and run `pnpm dev`, or ask you), and how to stop it (Ctrl+C; the database keeps
running in Docker until `docker compose stop postgres`). Then offer the next step: the
`agentpress-integrate` skill turns the starter assistant into theirs.

## Repairs

Run `npx agentpress-core doctor` first. Then match the symptom:

| Symptom | Fix |
|---|---|
| the page does not open | the server is not running: `pnpm dev`. Check `/press/health` |
| `db:false`, or "could not start Postgres" | Docker is closed: ask the owner to open Docker Desktop, then `pnpm dev` |
| `EADDRINUSE` on 8787 | another copy is running. Stop it, or use `PRESS_PORT=8790` |
| sign-in fails with the password | the password applies only to an account with none: add `PRESS_ADMIN_PASSWORD_RESET=1` to `.env` for one start, then remove it |
| answers quote documents, no AI | no key: `pnpm providers`, then step 5 |
| "schema is newer than this platform" | the database was used by a newer release. Do not downgrade. Run `npx agentpress-core upgrade --check` |
| something else | `npx agentpress-core db status`, then the Troubleshooting table in `docs/tutorials/01-first-run.md` |

## Limits to state plainly

- This runs only on this computer. Visitors on the internet cannot reach `127.0.0.1`. Putting it
  online is a deployment (`docs/deployment.md`), with a server, a domain and HTTPS.
- The Community edition allows up to 3 projects and 10 agents (`docs/editions.md`).
- AI usage costs money at the provider. Studio shows the cost of each answer.
