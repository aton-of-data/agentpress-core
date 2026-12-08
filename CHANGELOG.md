# Changelog

All notable changes to AgentPress Core are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/). What counts as stable is defined in
[docs/stability.md](docs/stability.md).

## [Unreleased]

### Added

- **Editions and licence keys** ([docs/editions.md](docs/editions.md)). Without a key an
  installation runs as Community, up to 3 projects and 10 agents; creating past a cap returns 402,
  and editing or removing agents always works. Pro and Enterprise keys are Ed25519-signed and
  verified offline (`PRESS_LICENSE_KEY` or `PUT /press/api/global/license`); `GET /press/api/meta`
  reports the edition and usage. Keys are issued with `scripts/license.mjs`.
- **Plugin `requires`**: a semver range of platform versions; an incompatible plugin is skipped
  and audited (`plugin.incompatible`) instead of loaded.
- **Docker image** (`Dockerfile`) and an `app` profile in `docker-compose.yml`.
- **Bun for the tooling** (`pnpm dev:bun`, `pnpm test:bun`, an optional CI job). The server stays on
  Node until the DeepSeek Harness runs on Bun ([docs/bun.md](docs/bun.md)).
- [docs/open-source.md](docs/open-source.md): licences, trademark, funding model and the list of
  what is left before a public launch.

- **Retrieval evals with chunk-drift detection**, on [`retrieval-eval`](https://www.npmjs.com/package/retrieval-eval).
  Every knowledge chunk has a content-addressed id (`c1:…`) derived from its document, revision,
  position, text and the chunker settings; search hits carry it as `chunkId` with `docUri`. Labels
  in `evals/<slug>.judgments.jsonl` are checked against the live corpus before anything is scored
  (`VALID`, `RE_ANCHORABLE`, `MERGED`, `SPLIT`, `ORPHANED`), `--fix` re-anchors the recoverable ones,
  and a score over drifted labels is never a pass. `pnpm eval:retrieval label|check|corpus`,
  `agentpress eval retrieval`, and the Studio routes `GET …/knowledge/corpus`,
  `POST …/knowledge/retrieval/candidates` and `POST …/knowledge/retrieval/check`.
  `pnpm test` checks committed labels against their blueprint with no server
  (`test/retrieval-files.test.mjs`). Guide: [docs/evals.md](docs/evals.md#retrieval-evals-and-chunk-drift).
- **The `agentpress` CLI** (`cli/`, published as `agentpress-core`): `new` with the plugin presets
  `minimal`, `support`, `sales` and `all`, and `plugin`, `add`, `blueprint`, `eval`, `check`,
  `doctor`, `dev`, `start`, `info`. See [docs/cli.md](docs/cli.md).
- A neutral starter client (`blueprints/starter.yaml`) with its committed retrieval labels.
- `registerChannel(id, { sendHuman, style })`: a channel plugin tells the agents how to write on it.

### Changed

- The internal workspace package is `agentpress-platform` (was `@agentpress/core`, a scope this
  project does not own). Plugins keep importing `../../packages/core/src/sdk.js`.
- The product identity of this repository is neutral: `AgentPress Core`, home client `starter`,
  English, UTC.
- The default eval judge rubric is neutral. What a client wants beyond honesty and brevity (a sales
  next step, a tone) belongs in the suite's `judge_style` and each rubric.
- Base eval patterns (refusal, contact request, "I am human") also recognise English and Spanish.
- The `director` plugin hands a request for a person to the model in English and Spanish too, not
  only in Portuguese.
- The knowledge assistant answers in the operator's language instead of always in Portuguese.
- The WhatsApp writing rules moved from the core into the `channel_whatsapp` plugin.

### Fixed

- Exporting a client whose only collection is not `geral` dropped the collection from its
  documents, so importing the export again duplicated them in `geral`.

## [1.0.0] - 2026-12-03

First release: an open-source framework for building agentic panels, with a documented contract.

### Added

- **Clients.** One installation serves many clients. Each has its own agents, knowledge base, public
  chat at `/c/<slug>`, people and roles, budget and audit trail.
- **Studio**, the admin app: agents, tema, plugins, conversations, human handoff, leads, costs,
  versions and users.
- **Plugins.** A folder with an `index.js` that default-exports `definePressPlugin({...})`: tools,
  hooks (`inbound`, `outbound`, `persona`), settings, permissions, knowledge connectors
  (`retriever`), OAuth connections (`connection`), channels (`setup`), scheduled jobs and eval
  scenarios (`evals`). Tool names carry the plugin id. `formerly` renames a tool without breaking
  published versions.
- **Shipped plugins**: greeting, business hours, date and time, calculator, PII redaction, content
  guard, closed answers (`director`), knowledge, lead capture, human handoff, HTTP tools, observability,
  the board (`kanban`), meetings, Google Agenda, WhatsApp, the connectors for Vertex AI Search, Azure
  AI Search, Bedrock, Elasticsearch, Pinecone, OpenAI vector stores and any HTTP retriever, and two
  scouts: public tenders and prospecting.
- **Blueprints**, format 1: a client as one YAML file, strict on import, secrets never exported.
  Managed blueprints follow the repository on every deploy.
- **Versions and progressive delivery**: alpha and beta slices, stable rollout, rollback, optional
  review before publishing.
- **Evals**: YAML suites with gates, a generator, live runs against the public chat API, and
  contract tests in `pnpm test`.
- **Knowledge**: collections, connectors, a knowledge assistant in Studio, hybrid search on
  Postgres with pgvector.
- **Observability**: traces, events, logs and alerts in Studio, hash-chained records, export to
  Datadog, OpenTelemetry or a webhook.
- **Channels and e-mail**: WhatsApp Cloud API, sending through Resend with replies routed to the
  right card, calendar invitations as `.ics`, client e-mails in the client's own theme.
- **Board** with cards, batches and standing cards for agents that run on a schedule.
- **Product identity** in `config/product.yaml` (`name`, `home`, `service`, `language`), and
  generators: `pnpm create:product` and `pnpm create:plugin`.
- **Languages**: pt-BR, en and es.
- **Deployment**: a long-running process behind a TLS proxy, or Vercel and Neon through
  `pnpm build:vercel`.
- **Boundaries enforced by test** (`test/architecture.test.mjs`): a plugin imports only the SDK, and
  the core does not import or name a plugin.
- **Documentation**: [docs/extending/](docs/extending/README.md) (a guide for each extension point),
  [examples/plugins/](examples/plugins/README.md), [prompts/](prompts/README.md) and
  [AGENTS.md](AGENTS.md) for AI coding agents, and the community files of the repository.

### Security

- Postgres with pgvector is required everywhere. `DATABASE_URL` is required and the process refuses
  to start without it.
- Plugins reach the network only through `ctx.fetch`, which checks declared hosts and refuses private
  addresses and redirects.
- Strict blueprint import refuses unknown and retired keys instead of ignoring them.
- Failed sign-ins are counted in the database and locked for 15 minutes after 20 failures.
- Telemetry and audit records are hash-chained, and Studio checks the chain.
- A suspended instance does not show or publish again a release that already went out.
- A contact who asks not to be contacted is removed from every list, not only from one card.

[Unreleased]: https://github.com/aton-of-data/agentpress-core/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/aton-of-data/agentpress-core/releases/tag/v1.0.0
