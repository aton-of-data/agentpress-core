# AgentPress Core

[![ci](https://github.com/aton-of-data/agentpress-core/actions/workflows/ci.yml/badge.svg)](https://github.com/aton-of-data/agentpress-core/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/agentpress-core)](https://www.npmjs.com/package/agentpress-core)
[![licence](https://img.shields.io/badge/licence-Apache--2.0-blue)](LICENSE)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/aton-of-data/agentpress-core/badge)](https://securityscorecards.dev/viewer/?uri=github.com/aton-of-data/agentpress-core)
[![docs](https://img.shields.io/badge/docs-aton--of--data.github.io-informational)](https://aton-of-data.github.io/agentpress-core/)

**Documentation website:** https://aton-of-data.github.io/agentpress-core/ (tutorials, the Studio guide with pictures, the
API reference; in English, Portuguese and Spanish).

An open-source framework for building **agentic panels**: web apps where a team runs AI agents for
many clients, from one installation, with an admin screen that non-developers use every day.

You get the parts every such product needs, already isolated from each other:

- **Clients** (multi-tenant): each has its own agents, knowledge base, public chat at `/c/<slug>`,
  people and roles, cost budget and audit trail.
- **Studio**: the admin. Edit agents, publish versions with alpha, beta and stable rollouts,
  read conversations, take over a chat as a human, see leads, costs and traces.
- **Plugins**: a folder with one `index.js` adds tools, hooks, channels, knowledge connectors,
  scheduled jobs or OAuth connections.
- **Blueprints**: a whole client in one YAML file you can seed, import, export and version.
- **Evals**: a YAML suite that says how the agents must behave, run before you publish.
- **Retrieval evals**: labels of which passage answers which question, checked for chunk drift
  after every re-chunk or edit and re-anchored when the text is still there.

Agents run on the [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh) (`dsh`) with
any provider you configure: DeepSeek, Anthropic, OpenAI, Google Gemini, OpenRouter, or any
OpenAI-compatible server such as Ollama. With no key at all the platform runs **offline**: answers
quote the knowledge base, which is enough to try everything else.

It is a framework, not a hosted service and not a finished product. You build your product on it.

```mermaid
flowchart LR
  visitor[Visitor] -->|/c/&lt;slug&gt;, widget| web[apps/web chat]
  operator[Operator] --> studio[apps/studio Studio]
  channel[WhatsApp, e-mail] --> plugins
  web --> core
  studio --> core
  subgraph core[packages/core]
    http[http.js] --> runtime[runtime.js turns]
    runtime --> guard[guard.js policy and egress]
  end
  core <--> plugins[plugins/*]
  runtime --> providers[Model providers]
  core --> pg[(Postgres + pgvector)]
```

Full documentation, with tutorials, reference and diagrams: **[docs/README.md](docs/README.md)**.

## Quick start

**Online in one command.** In an empty folder, with Node 22.19+ installed:

```bash
npx agentpress-core setup
```

It creates the project in that folder, logs in to Vercel (the only thing you do: confirm in the
browser), creates the Neon database, sends the generated keys to Vercel and publishes. It ends with
one link: open it, create your account and paste the AI key in **Modelos e provedores**. Everything
else happens in Studio. Running it again resumes where it stopped and redoes nothing
([docs/deployment.md](docs/deployment.md#vercel--neon)).

**To work on it locally**, you need Node 24 (recommended) or 22.19 and later, pnpm, and Docker for the local Postgres. On Node 22,
`pnpm install` warns that the harness wants Node 24.9 or later; the test suite runs on 22.19, 24 and 26 in CI. The Docker image uses Node 26.

```bash
npx agentpress-core new my-app
cd my-app
pnpm dev
```

`pnpm dev` installs dependencies on the first run, creates `.env`, starts Postgres with pgvector
from `docker-compose.yml`, starts the platform and prints the Studio URL and the first admin token.
Open `http://127.0.0.1:8787/press/studio/`. Add a provider key to `.env` (for example
`DEEPSEEK_API_KEY`) to use a real model, and restart.

Inside a project, the `agentpress` command manages it:

| Command | What it does |
|---|---|
| `agentpress plugin <id>` / `plugin install <folder\|.tgz>` / `plugin list` | create, install (checks id, `requires`, permissions, sha256) and list plugins |
| `agentpress blueprint …`, `agentpress eval …` | clients as files, behaviour tests |
| `agentpress doctor`, `agentpress db status` | check the environment and the database schema |
| `agentpress license status` | edition, caps and usage |
| `agentpress upgrade --check` | compare the project's platform with the CLI |
| `agentpress completion bash\|zsh` | shell completion |

Not a developer? Open an empty folder in a coding agent (Claude Code, Cursor, Codex) and paste
[prompts/install-locally.md](prompts/install-locally.md): the agent installs it, starts it and sets it up
for your business, using the skills every project ships ([docs/ai-assisted-setup.md](docs/ai-assisted-setup.md)).

Every command and its limits: [docs/cli.md](docs/cli.md). Step by step from zero:
[docs/tutorials/01-first-run.md](docs/tutorials/01-first-run.md).

Working on this repository itself instead of a generated project:

```bash
git clone https://github.com/aton-of-data/agentpress-core.git
cd agentpress-core
nvm use && pnpm dev
```

| Command | What it does |
|---|---|
| `pnpm dev` | local run with the sample clients and a fake business API |
| `pnpm start` | production start: no demo API, no private URLs |
| `pnpm offline` | run without any model call |
| `pnpm providers` | which providers have a key and what each tier resolves to |
| `pnpm test` | unit, HTTP security and architecture tests. Needs Postgres, no model key |
| `pnpm check` | syntax check of every source file |
| `pnpm eval <suite.yaml>` | live evals against a running server ([docs/evals.md](docs/evals.md)) |
| `pnpm eval:retrieval check <labels.jsonl>` | retrieval evals: labels checked for chunk drift, then scored ([docs/evals.md](docs/evals.md#retrieval-evals-and-chunk-drift)) |
| `pnpm eval:generate <blueprint>` | a starting eval suite for a blueprint |
| `pnpm create:plugin <id>` | a plugin folder from the template |
| `pnpm build:vercel` | the Vercel artifact ([docs/deployment.md](docs/deployment.md#vercel--neon)) |

## Concepts

| Term | What it is | Where |
|---|---|---|
| **Client** | One customer of yours: its agents, knowledge, chat, people, budget | a row in Postgres, created in Studio or from a blueprint |
| **Agent** | A persona with instructions, a model tier and an allow-list of tools. A client has up to 20 | `spec.agents` |
| **Spec** | Everything that defines a client's behaviour. Versioned and immutable once published | `spec` in a blueprint |
| **Plugin** | Tools, hooks, channels or jobs, shipped as a folder. Turned on per client | `plugins/<id>/index.js` |
| **Blueprint** | A client as one YAML file (`format: 1`) | `blueprints/*.yaml` |
| **Studio** | The admin app | `/press/studio/` |
| **Version** | A published spec. Rolled out as alpha, beta, then stable, and rolled back by number | Studio → Versões |
| **Eval** | A YAML scenario suite with pass gates | `evals/*.evals.yaml` |
| **Product** | What you build: this platform plus your clients, plugins and identity | a repository of yours |

## A plugin in 15 lines

```js
// file: plugins/weekday/index.js
import { definePressPlugin } from '../../packages/core/src/sdk.js'

export default definePressPlugin({
  id: 'weekday', name: 'Weekday', version: '1.0.0',
  description: 'Tells the agent which weekday a date falls on.',
  tools: [{
    name: 'weekday_of',
    description: 'Weekday of a date written as YYYY-MM-DD.',
    parameters: { date: { type: 'string', description: 'YYYY-MM-DD' } },
    required: ['date'],
    execute: ({ date }) => (/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date))
      ? { weekday: new Date(`${date}T12:00:00Z`).toLocaleDateString('en', { weekday: 'long', timeZone: 'UTC' }) }
      : { error: 'Use YYYY-MM-DD.' }),
  }],
})
```

Restart, open **Plugins**, switch it on, and add `weekday_of` to an agent's `tools`. The core loads
every folder under `plugins/` whose name does not start with `_`. A plugin imports only the SDK; a test
enforces it. The full walk-through, with a setting, a permission and a test, is
[docs/extending/first-plugin.md](docs/extending/first-plugin.md).

## A blueprint in 15 lines

```yaml
# file: blueprints/acme.yaml
format: 1
slug: acme                     # the chat is at /c/acme
spec:
  name: Acme
  language: en
  persona: You are Acme's assistant. Be brief and polite.
  agents:
    - slug: support
      name: Support
      description: Orders, delivery times and returns.
      instructions: Answer from the knowledge base. Say when you do not know.
      tier: small
      tools: [knowledge_search]
knowledge:
  - { title: Delivery, text: 'Orders arrive within 5 business days.' }
```

A file in `blueprints/` seeds the database on first boot, when it has no clients. Later, import it in
Studio. Fields and rules: [docs/blueprints.md](docs/blueprints.md).

## Architecture

```mermaid
flowchart LR
  visitor[Customer] --> chat["Chat /c/slug<br/>or a channel plugin"]
  admin[Operator] --> studio[Studio]
  chat --> http["http.js<br/>auth, RBAC, rate limits"]
  studio --> http
  http --> turn["runtime.js<br/>hooks, routing, release"]
  turn --> agent["dsh agent<br/>one session per conversation"]
  agent --> guard["guard.js<br/>default deny outside the roster"]
  guard --> plugin["plugin tools<br/>ctx.fetch checks egress"]
  turn --> pg[("Postgres + pgvector<br/>every row has tenant_id")]
  plugin --> pg
  agent --> llm[Model providers]
```

One Node process hosts every client. The client of a request comes from the URL or the signed-in
membership, never from anything a model says. Plugins reach the outside only through `ctx.fetch`,
which checks the host a plugin declared and refuses private addresses. Details:
[docs/architecture.md](docs/architecture.md), [docs/system.md](docs/system.md).

## Documentation

Read it as a website at https://aton-of-data.github.io/agentpress-core/, built from `docs/` on every push to `main`.

| Read | For |
|---|---|
| [docs/extending/](docs/extending/README.md) | **extending**: which extension point fits, then a guide for each (plugin, channel, knowledge connector, scheduled agent, OAuth connection, blueprint, evals, theme and languages, publishing) |
| [examples/plugins/](examples/plugins/README.md) | two complete example plugins with tests |
| [prompts/](prompts/README.md) | ready-to-paste prompts for AI coding agents, and [AGENTS.md](AGENTS.md) |
| [docs/product.md](docs/product.md) | building a product on the platform: identity, clients, updates, checklist |
| [docs/blueprints.md](docs/blueprints.md) | the client file |
| [docs/plugins.md](docs/plugins.md) | the plugin contract: context, permissions, hooks, settings |
| [docs/architecture.md](docs/architecture.md) | modules, boundaries, isolation model |
| [docs/system.md](docs/system.md) | the running process, the data, the Vercel artifact |
| [docs/studio.md](docs/studio.md) | Studio for operators |
| [docs/knowledge.md](docs/knowledge.md) | collections, connectors, the knowledge assistant |
| [docs/evals.md](docs/evals.md) | suites, live runs, gates |
| [docs/scouts.md](docs/scouts.md) | agents that look outside on their own |
| [docs/observability.md](docs/observability.md) | traces, logs, alerts, export |
| [docs/deployment.md](docs/deployment.md) | production checklist, systemd, Vercel and Neon, backups |
| [docs/security.md](docs/security.md) | trust boundaries, guarantees, operator duties, known gaps |
| [docs/stability.md](docs/stability.md) | what is stable, semver rules, known limits |
| [docs/cli.md](docs/cli.md) | the `agentpress` command line |
| [docs/i18n.md](docs/i18n.md) | languages: pt-BR, en, es |
| [docs/editions.md](docs/editions.md) | Community (free) and Enterprise editions, licence keys |
| [docs/enterprise.md](docs/enterprise.md) | Enterprise: SSO, custom roles, audit export, support agreement, how to buy |
| [docs/open-source.md](docs/open-source.md) | licences, trademark, how the project is funded, what is left |
| [docs/bun.md](docs/bun.md) | running the tooling on Bun, and why the server stays on Node |
| [docs/multisite.md](docs/multisite.md) | networks of clients: a design, partly built (written in Portuguese) |

## Status and limits

Version **1.1.0**. The SDK, the plugin definition, blueprint format 1 and the public chat API are
stable and follow semver ([docs/stability.md](docs/stability.md)). Everything else is internal. Read
these before you depend on it:

- **The harness is a release candidate.** Agents run on `@deepseek-ai/dsh`, pinned to `0.2.2-rc.5`.
  Bump every `@deepseek-ai/*` package together and re-run `pnpm test` and `pnpm dump-config`.
- **Postgres with pgvector is required**, in development, tests and production.
- **Plugins are trusted code** in the same process. There is no sandbox between a plugin and the
  host. Review a plugin's source before you enable it.
- **Scaling is per process.** The session roster, conversation locks and rate limits live in each
  process. Route a client to one replica and repeat rate limits at the edge.
- **No compliance claim.** Legal duties (GDPR, LGPD and others) belong to the operator. There is no
  per-person export or erase endpoint; erasure is an SQL operation.
- **The interface's source language is Portuguese.** Studio and the chat can be shown in English and
  Spanish through catalogs; what is covered is in [docs/i18n.md](docs/i18n.md). Documentation is in English.

## Contributing

Bug reports, plugin ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md)
first: it has the setup, the boundaries a test enforces, the commit convention, the DCO sign-off
(`git commit -s`) and the pull request checklist. Larger changes start as an [RFC](rfcs/README.md);
decisions already taken are in [docs/decisions/](docs/decisions/README.md). Plans:
[ROADMAP.md](ROADMAP.md). Releases: [RELEASING.md](RELEASING.md). Other pages: [SUPPORT.md](SUPPORT.md), [SECURITY.md](SECURITY.md),
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [GOVERNANCE.md](GOVERNANCE.md).

## Licence

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Without a licence key an installation runs as Community: up to 3 projects and 10 agents. An
Enterprise key lifts those caps, turns on SSO, custom roles and audit export, and comes with a support
agreement. The code is the same; see [docs/editions.md](docs/editions.md) and
[docs/enterprise.md](docs/enterprise.md). The `ee/` folder holds the paid plugins under its own
source-available licence ([ee/LICENSE](ee/LICENSE)); everything else is Apache-2.0.

Once a day an installation sends its version, edition and the number of projects and agents (no chats,
names or e-mails). Turn it off with `PRESS_TELEMETRY=off`: [docs/telemetry.md](docs/telemetry.md).
