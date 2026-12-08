# Create a product on this platform

AgentPress Core is a platform. A product is what your team builds on it: its identity, its clients,
its plugins, its brand and its evals. This guide takes a new team from the generator to a first
agent in production. The rules that keep the platform stable are in [stability.md](stability.md).

## Platform and product

| Path | Owner | What you do with it |
|---|---|---|
| `packages/core/` | platform | do not change; take updates |
| `apps/studio/`, `apps/web/` | platform | do not change; set the look with the theme |
| `profiles/press/` | platform | do not change |
| `scripts/`, `test/`, `bench/` | platform | do not change; run them |
| `evals/run.mjs`, `evals/retrieval.mjs`, `config/providers.yaml` | platform | do not change; `config/providers.yaml` declares the providers and models |
| `plugins/<shipped id>/` | platform | enable and configure; do not change |
| `plugins/<your id>/` | you | write |
| `config/product.yaml` | you | product identity: `name`, `home`, `service`, `language`, optional `timezone` |
| `blueprints/` | you | your clients, one YAML file each |
| `brand/`, `apps/site/` | you | your assets and, optionally, your own public site |
| `evals/*.evals.yaml` | you | your eval suites |
| `docs/` | you | replace with your own guides |
| `AGENTS.md`, `CLAUDE.md`, `.claude/skills/`, `.claude/agents/` | you | instructions for coding agents ([ai-assisted-setup.md](ai-assisted-setup.md)); edit them as the product grows |
| `.env`, `data/` | you | never commit them |

The shipped plugin folders are listed in [system.md](system.md#modules). Which extension point fits
which need: [extending/](extending/README.md).

## 1. Generate the product

With the command line ([cli.md](cli.md)):

```bash
npx agentpress-core new acme-agents
cd acme-agents          # then continue with nvm use, below
```

Or from a clone of this repository:

```bash
pnpm create:product ../acme-agents --name "Acme Agents" --slug acme
cd ../acme-agents
nvm use                 # Node 22.19+ (see .nvmrc)
pnpm install --frozen-lockfile
pnpm dev                # creates .env, starts Postgres with docker compose, seeds the first client
```

`pnpm dev` needs Postgres. It starts the local one from `docker-compose.yml` when `DATABASE_URL`
in `.env` points at localhost. Studio's URL and the first admin token are printed on start.

## 2. Set the identity

Edit `config/product.yaml`. It has these keys; any other is refused at boot:

| Key | Meaning | Rule |
|---|---|---|
| `name` | display name, shown in Studio (title and sign-in), in messages and in the brand-import user agent | 1 to 60 characters |
| `home` | slug of the product's own client: the one that presents and supports the product itself | `[a-z0-9-]`, 2 to 41 characters |
| `service` | machine name: the log service and the domain of the admin e-mail of a new database (`admin@<service>.local`) | `[a-z0-9-]`, 2 to 41 characters |
| `language` | default of new clients and of Studio | `pt-BR` (default), `en` or `es` |
| `timezone` | default of plugins that show or check the time | IANA zone, `UTC` when absent |

`packages/core/src/product.js` loads and validates the file once at boot. The file is found through
`PRESS_PRODUCT_FILE`, then the working directory, then the repository. Plugins read the identity
through the SDK (`PRODUCT`, `isHome(slug)`).

## 3. Write the first client and agent

A client is one blueprint file. Start with a minimal one in `blueprints/acme.yaml`:

```yaml
format: 1                  # blueprint format, the only one this version reads
slug: acme                 # becomes /c/acme
spec:
  name: Acme
  language: pt-BR
  persona: |
    You are Acme's assistant. Be brief and polite.
  agents:
    - slug: atendimento
      name: Atendimento
      description: Perguntas sobre pedidos, prazos e trocas.
      instructions: Answer from the knowledge base. Say when you do not know.
      tier: small
      tools: [knowledge_search]
      max_steps: 3
knowledge:
  - title: Prazos
    text: |
      # Prazos
      Entregas em até 5 dias úteis.
```

A blueprint in `blueprints/` seeds the database on first boot, when the client table is empty. Later
changes go through Studio, or through import in Studio (Visão geral → Importar blueprint).
Field reference: [blueprints.md](blueprints.md).

## 4. Brand

- **Theme**: `spec.theme` in the blueprint sets title, accent colour, light or dark mode, welcome text
  and starters. Studio → Tema changes it later.
- **Brand import**: in Studio, *Novo cliente* → *Importar marca* reads a client's site and proposes
  name, logo, palette and font.
- **Public site** (optional): a product that wants a public site of its own puts static files in
  `apps/site/`. The Vercel build serves them at `/` when the folder exists. The platform ships none.

## 5. Plugins

```bash
pnpm create:plugin acme_pedidos --name "Acme pedidos"
```

This creates `plugins/acme_pedidos/index.js`. Then:

1. Set `id`, `permissions` and `settings`. Declare only what you use.
2. Name every tool with the plugin id as prefix (`acme_pedidos_status`). Tool names share one
   namespace.
3. Add a test in `test/` for any pure logic.
4. Turn it on for a client in the blueprint (`spec.plugins.acme_pedidos: { enabled: true }`) or in
   Studio → Plugins.

The full contract is in [plugins.md](plugins.md), and a step-by-step guide is
[extending/first-plugin.md](extending/first-plugin.md). For a tool that calls an OAuth service, use the
`connection` field, not a pasted key ([extending/external-account.md](extending/external-account.md)).

### Closed answers: the `director` plugin

Fixed answers to fixed questions (a deadline, a definition, a policy) belong in data, not in code.
The `director` plugin ("Respostas fechadas") reads its plays from the client's blueprint. A play is
data, not a regex. Each play has an `id`, the match keys `all`, `none` and `starts`, and a `reply`:

```yaml
spec:
  plugins:
    director:
      enabled: true
      plays:
        - id: prazo-entrega
          all: [[prazo, entrega]]
          none: [cancelar]
          starts: [oi]
          reply: Entregas em até 5 dias úteis.
```

How a play matches (from `plugins/director/logic.js`):

| Key | Rule |
|---|---|
| `all` | a list of groups. The message must contain at least one phrase of **each** group |
| `none` | if the message contains any of these phrases, the play does not match |
| `starts` | when given, the message must start with one of these phrases |
| phrase ending in `*` | matches a prefix of a word |

The first play that matches answers with its `reply`. A play list holds at most 60 plays. A message with
an e-mail address, a phone number, or a request for a person never matches a play: it goes to the model
and its tools. A message that matches no play goes to the model unchanged.

## 6. Evals

Write a suite for the agent before the first real client:

```bash
pnpm eval:generate blueprints/acme.yaml > evals/acme.evals.yaml
pnpm eval                              # against the local server (pnpm dev running)
```

Review the generated rubrics and add the client's real questions. Blueprints can name their suite with
`evals_file` (see [blueprints.md](blueprints.md#managed-blueprints)). Gates and categories:
[evals.md](evals.md).

## 7. Deploy

Follow [deployment.md](deployment.md). The two paths are Vercel with Neon (`pnpm build:vercel` builds
the artifact) and a long-running process behind a TLS proxy.

## What you may change and what you must not

You may change everything you own (table above). You must not:

- **Change `packages/core/` to change behaviour.** Your copy then conflicts with every update. Propose
  the change upstream ([CONTRIBUTING.md](../CONTRIBUTING.md)), or build the capability as a plugin.
- **Break a boundary.** `test/architecture.test.mjs` runs on every `pnpm test` and enforces them:

  | Test | Rule |
  |---|---|
  | a plugin imports the SDK | a plugin imports `sdk.js`, its own files and `node:` modules only |
  | a plugin reads its own data | settings, storage and connected account of its own id only |
  | plugin traffic | `ctx.fetch` or `pluginFetch`; no SQL in plugins |
  | tool names | every tool name starts with the plugin id |
  | the core | does not import or name a plugin, its tools or its card fields |

- **Put a secret in a blueprint or in a plugin file.** Use a `secret` setting. Exports strip secrets.
- **Set `PRESS_DEMO=1` in production.** It allows private addresses for the seeded blueprints.
- **Turn off a check.** The guard, the roster and the egress check are the isolation model
  ([architecture.md](architecture.md#isolation-model)).
- **Use a retired blueprint key.** `spec.policy`, `spec.director`, `agents[].knowledge`,
  `agents[].temperature` and `theme.show_trace` are refused on import ([blueprints.md](blueprints.md)).

## Taking platform updates

Releases list every change in [CHANGELOG.md](../CHANGELOG.md). To update:

1. Read the CHANGELOG from your version to the new one. Read **Upgrading** first.
2. Copy the platform paths from the new release: `packages/core/`, `apps/studio/`, `apps/web/`,
   `profiles/press/`, `scripts/`, `test/`, `bench/`, `docs/`, `config/providers.yaml`,
   `evals/run.mjs`, `evals/retrieval.mjs`, and the shipped plugin folders you did not change. Keep your
   own folders.
3. Merge `package.json` scripts and dependencies by hand. Keep your own scripts.
4. `pnpm install --frozen-lockfile`, then:

   ```bash
   pnpm check && pnpm test
   ```

5. Edit each blueprint the upgrade notes name (retired keys, `format: 1`).
6. Check the resolved composition with `pnpm dump-config`. Run `pnpm eval` on a staging instance.
7. Deploy.

## Checklist before real clients

- [ ] **Backups**: a scheduled `pg_dump`, or your provider's point-in-time restore. Protect the dumps
      (they hold conversations and leads). See [deployment.md](deployment.md#backups).
- [ ] **Restore test**: restore a backup into an empty database and start the host against it.
- [ ] **`PRESS_SECRET`**: set, and the same on every instance. It signs plugin connection state.
- [ ] **Admin access**: `PRESS_ADMIN_EMAIL` and a long `PRESS_ADMIN_PASSWORD` (at least 10 characters),
      stored in a password manager. Delete `data/admin-token.txt` after you store the token.
- [ ] **Rate limits behind a proxy**: `PRESS_TRUST_PROXY=1` only behind a proxy you control. Tune
      `chatPerMinutePerIp` and `chatPerMinutePerVisitor` in `profiles/press/cordis.patch.yml`. With
      more than one instance, repeat the limits at the edge.
- [ ] **Budgets**: a monthly budget for each client, and the global ceiling in Studio → Política. Check
      the prices (`DEFAULT_PRICING` in `packages/core/src/runtime.js`, or set them in Studio).
- [ ] **Evals**: `pnpm eval` passes the gates. The `seguranca` category passes 100%.
- [ ] **Release review**: *Exigir revisão* is on for the network if no version should reach customers
      without an approver.
- [ ] **Health**: a supervisor restarts the process; `/press/health` is checked; `cacheSync` is `true`
      when running more than one replica.
- [ ] **Data protection**: a retention period and a procedure for access and deletion requests
      ([security.md](security.md#operator-responsibilities)).
