# Changelog

All notable changes to AgentPress Core are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/). What counts as stable is defined in
[docs/stability.md](docs/stability.md).

## [Unreleased]

## [1.5.0] - 2026-12-19

### Added

- **The vendor keyring has its first key pair, `vk-2026a`** (`VENDOR_KEYS` in
  `packages/core/src/edition.js`, sha256 fingerprint
  `04b15294053b4ee1fa4e2970ab8b05b9a8c605be2ecdec512e54c9b231451a7f`). Enterprise licence keys signed
  by the maintainers now verify. Releases up to 1.4.0 have an empty keyring and refuse every key.
- **`llms.txt` on the documentation website** (https://llmstxt.org): an index of the English pages,
  each with its first sentence, for language models and coding agents. `pnpm docs:site` writes it.

## [1.4.0] - 2026-12-10

### Changed

- **`setup` starts with no client.** The project the one-command `setup` creates has no starter
  blueprint (`blueprints/<slug>.yaml`): Studio opens on an empty client list with **Novo cliente**, so
  the free edition's 3 clients are all the person's (Studio cannot rename or delete a client).
  `agentpress new` still writes the starter client. `createProduct` takes `starter: false` for this.

- **One-command install: `npx agentpress-core setup`.** Run from an empty folder it creates the project
  there (the same generator, template, lockfile and defaults as `new`, no question asked: language pt-BR
  when the system speaks Portuguese, else en; the computer's time zone), then links Vercel, creates the
  Neon database, sends the keys and publishes. In a folder that is neither empty nor a project it uses
  `./agentpress`. Everything after that happens in Studio.
- **`setup` publishes by default** (`--no-deploy` to stop before; `--deploy` now means "publish even when
  nothing changed"). Re-running resumes: the project, the Vercel link, the database and `PRESS_SECRET`
  are kept, and nothing is redeployed when nothing changed. While no admin account exists, a run makes a
  new first-access code and prints its link (the old code stops working), so a lost link is one re-run away.
- **Calm, plain output.** Six numbered steps, in Portuguese when the system speaks it (else English), and
  at the end only the first-access link and "Abra o link, crie sua conta e cole a chave da IA em Modelos e
  provedores." Every error is one sentence that says what to do (Vercel's own words follow as a detail).
  Not logged in to Vercel without a terminal, it stops and says to run `vercel login`; in a terminal,
  confirming the login in the browser is the only human step.
- Unchanged from 1.3.1: 192-bit setup code valid 72 hours, values on stdin, sensitive variables, the exact
  `vercel@68.9.0` pin, and `PRESS_PUBLIC_URL` is never a per-deployment URL.

## [1.3.1] - 2026-12-10

### Security

- **A provider turned off is never called.** In 1.3.0 a provider with `enabled: false` but an
  `apiKeyEnv` still got a route, and an agent pinned with `failover: false` fell back to its own model
  even when that model was not usable. Together, a client owner could make the platform send a
  provider key (from the environment or from Studio) to a provider the operator had turned off. Now a
  disabled provider gets no route, and a pinned model that is not allowed or not available is never
  routed (the turn uses the normal chain). The second part also closes an older way to use a model
  outside the client's allowed list.
- **First access only on an empty installation.** The Studio first-access form now opens only while
  the installation has no user account at all, and refuses an e-mail that already exists. In 1.3.0
  it opened whenever nobody had a password, so whoever held a `PRESS_SETUP_CODE` could take over an
  admin who signs in with a token or SSO. Failed attempts also have an instance-wide cap that a forged
  `X-Forwarded-For` cannot dodge.
- **`agentpress setup`:** runs an exact Vercel CLI version through npx (`vercel@68.9.0`), never stores
  a per-deployment URL as `PRESS_PUBLIC_URL`, and accepts only an exact `*.vercel.app` host from the
  deploy output.
- **Setup codes expire and are longer.** `PRESS_SETUP_CODE` needs 20+ characters (was 8). A code
  ending in `.<unix seconds>` is refused after that moment; `agentpress setup` now writes a 192-bit
  code valid for 72 hours (`--new-code` makes another). Studio says when a link has expired.

### Fixed

- A replica that resynchronises its cache (after a missed notification) now reloads the provider
  keys saved in Studio too.

## [1.3.0] - 2026-12-10

### Added

- **Provider API keys in Studio.** On **Modelos e provedores**, platform admins paste a provider's
  key (field **Chave da API**, buttons **Salvar** and **Remover**). It is stored encrypted
  (AES-256-GCM, keyed from `PRESS_SECRET`) in `press_settings.provider_keys`, never returned to the
  browser (only its source and last 4 characters), and audited without the value. The provider turns
  on in the running process, with no restart, and on every replica and cold start. A variable in the
  environment (`DEEPSEEK_API_KEY`, ...) still wins and locks the field.
  `GET /press/api/global/provider-keys`, `PUT` and `DELETE /press/api/global/provider-keys/{env}`.
- **First access in Studio.** With `PRESS_SETUP_CODE` set and nobody with a password yet, the link
  `/press/studio/#/primeiro-acesso?codigo=...` lets the person who deployed create the first platform
  admin (name, e-mail, password). The code works once (`setup_done`) and never again.
  `GET` and `POST /press/v1/auth/first-access`. `PRESS_ADMIN_EMAIL` / `PRESS_ADMIN_PASSWORD` keep working.
- **`agentpress setup`** puts a project on Vercel + Neon without typing or writing a secret: links the
  project, creates the database, sends `PRESS_SECRET`, `PRESS_SETUP_CODE` and `PRESS_PUBLIC_URL` to
  Vercel (sensitive, on stdin), deploys and prints the first-access link. Uses Vercel CLI 68 flags
  (`--meta`, `--billing-plan`, `env add --environment`).

### Changed

- Every non-DeepSeek provider with an `apiKeyEnv` now gets its route at boot, so a key saved later
  needs no restart.
- No database migration: the keys and `setup_done` live in the existing `press_settings` table.

## [1.2.0] - 2026-12-08

### Added

- **Documentation website** built from `docs/` with no new dependency (`pnpm docs:site`): sidebar,
  search, light and dark themes, EN / PT-BR / ES, the API reference from `openapi.yaml`. Published
  to GitHub Pages by `.github/workflows/docs.yml` once Pages is turned on.
- **Tutorial 05, Enterprise** in English, Portuguese and Spanish, and tutorials 01–04 rewritten with
  prerequisites, checks, troubleshooting with the real messages, and pictures. New Studio pictures
  for the 1.2.0 screens in the three languages.
- **Daily check-in** ([docs/telemetry.md](docs/telemetry.md)): once a day an installation sends its
  version, edition and counts of projects and agents, and learns the latest version. On by default;
  `PRESS_TELEMETRY=off`, `DO_NOT_TRACK=1` turn it off and `PRESS_TELEMETRY=print` only shows it.
  Never sends chats, names, e-mails or keys. Studio shows the state and "Versão nova disponível".
  [ADR 0010](docs/decisions/0010-opt-out-checkin-and-enterprise-usage-report.md).
- **Enterprise usage report**: `GET /press/api/global/license/report`, a button in Studio and
  `agentpress license report`, for installations that cannot reach the check-in server.
- **`white_label` and "Feito com AgentPress"**: the public chat shows a small link and a
  `<meta name="generator">` tag; `theme.hide_branding: true` hides the link with the Enterprise
  feature `white_label`.
- **Enterprise edition features** ([docs/enterprise.md](docs/enterprise.md)), each switched on by a
  licence key that lists it:
  - **SSO with OpenID Connect** (`sso`): the `ee/sso_oidc` plugin signs people in to Studio with
    the company account (Microsoft Entra ID, Google Workspace, Okta, Keycloak and other OIDC
    providers). Only people an administrator already added can sign in.
  - **Custom roles** (`custom_roles`): `GET`/`PUT /press/api/global/roles` and the Studio screen
    "Papéis". Existing custom roles keep working after a key ends; only editing needs the key.
  - **Audit export** (`audit_export`): `GET /press/api/global/audit/export` and
    `GET /press/api/tenants/:id/audit/export`, CSV or JSONL, with a date range.
- Plugin fields `feature` (a licence feature the plugin needs) and `signIn` (a Studio sign-in
  method). The core owns the signed state, PKCE, nonce and the session (`signin.js`).
- `ee/`: paid plugins under a source-available commercial licence (`ee/LICENSE`), loaded like
  `plugins/` and shipped in the Docker image, the Vercel build and generated products
  ([ADR 0009](docs/decisions/0009-enterprise-features-in-ee-and-core.md)).
- A Studio "Auditoria" tab per client, and a draft support agreement template
  ([docs/enterprise/support-agreement-template.md](docs/enterprise/support-agreement-template.md)).
- **Coding-agent kit in every product.** `agentpress-core new` now writes `AGENTS.md` and
  `CLAUDE.md` (`@AGENTS.md`) and copies two Agent Skills, `agentpress-setup` (install, start, add
  the AI key, repair) and `agentpress-integrate` (interview the owner, blueprint, documents,
  plugins, evals, website), and a read-only `agentpress-checker` agent. Guide:
  [docs/ai-assisted-setup.md](docs/ai-assisted-setup.md).
- [prompts/install-locally.md](prompts/install-locally.md): a prompt a non-technical owner pastes
  into a coding agent in an empty folder to install, run and set up AgentPress.
- **Studio, screen by screen** ([docs/studio-guide.md](docs/studio-guide.md)): every Studio screen
  with a picture and what you do there, in English, Portuguese and Spanish, the pictures taken in each
  Studio language. `scripts/docs-screenshots.mjs` regenerates them from a local instance.
- **Portuguese and Spanish documentation** for people who run AgentPress
  ([docs/pt-BR/](docs/pt-BR/README.md), [docs/es/](docs/es/README.md)): the Studio guide, the first
  tutorial (now with pictures in all three languages) and the AI-assisted setup.
- CI runs the test suite on Node 26 too.

### Changed

- **Licence keys are format v2** (`apl2.`, [docs/licence-keys.md](docs/licence-keys.md)). Every key
  carries two signatures, Ed25519 and ML-DSA-65 (a post-quantum signature, FIPS 204), and both must
  verify where the runtime supports ML-DSA-65 (Node 24.7 or newer). `PRESS_LICENSE_REQUIRE_PQ=1`
  refuses a key on a runtime without it. The public keys are a keyring, `VENDOR_KEYS`, with a
  `kid` for each key pair; `REVOKED_KIDS` and `REVOKED_LICENCES` refuse a key pair or a licence id.
  The keyring ships empty until the maintainers publish their keys, so until then every key is
  refused. Keys in the v1 format are refused. The key-issuing script is removed from this repository:
  keys are issued with the maintainers' private tooling, and this repository holds only the verifier
  and the public keys.
- **Two editions: Community (free) and Enterprise.** The `pro` edition is gone; a key with
  `"edition": "pro"` is refused and the installation runs as Community. No Pro key was ever
  issued. [docs/editions.md](docs/editions.md) lists what Enterprise includes, and
  [docs/open-source.md](docs/open-source.md) compares how other open-source frameworks earn money
  ([ADR 0008](docs/decisions/0008-two-editions-community-and-enterprise.md)).
- **Offline answers read like answers.** With no model key, the reply is the lines of the best passage
  that share words with the question, as a list when there are several short ones, ending at a full
  sentence, then a `Fonte:` line (`Source:`, `Fuente:`) with the document and the others it found. It
  no longer opens with a fixed "What I found in" preface or cuts a word in half.
- `knowledge_search` keeps one sentence or list item per line instead of joining a passage into one
  line, so models see the document's structure (headings, lists, table rows).
- The Docker image runs on Node 26 and installs the pnpm that `package.json` pins (Node 25 and later
  ship without corepack).
- Dependencies: `js-yaml` 5 (the core imports its namespace; no blueprint, config or suite uses YAML
  merge keys or timestamps, whose meaning changed), and the GitHub Actions group update.

### Fixed

- `prompts/create-product.md` and `docs/product.md` now list the optional `timezone` key of
  `config/product.yaml`.
- The release job no longer fails downloading the Docker build record (it is no longer uploaded), which
  left v1.1.0 without its GitHub release until it was created by hand.
- Studio texts built from pieces (a value inside a sentence, two sentences in one text, short words,
  the Observability range labels) are now translated in English and Spanish.

### Security

- Nobody can assign a role that grants a permission they do not hold. Before, a user with
  `users.global.manage` could make anyone a platform administrator; only administrators held that
  permission, but custom roles make it assignable.

## [1.1.0] - 2026-12-07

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
- **Versioned database migrations** (`packages/core/src/migrations.js`): each runs once, in order,
  under an advisory lock, recorded in `press_schema_migrations`. A database newer than the code
  is not served: the process logs the error and `/press/health` reports `ready: false` and
  `bootFailed: true` (no silent downgrade). Existing databases record the baseline on their next start.
- **Studio "Licença e edição"**: edition, usage against caps, install or remove a key; a 402 points
  to it, and the client list warns when the project cap is reached.
- **Documentation**: a hub ([docs/README.md](docs/README.md)) organised as tutorials, how-to,
  reference and explanation; four verified tutorials; ten Mermaid diagrams in
  [docs/architecture.md](docs/architecture.md); the configuration reference and an OpenAPI 3.1
  description of every route, both checked against the code by `test/openapi.test.mjs`.
- **Project process**: architecture decision records ([docs/decisions/](docs/decisions/README.md)),
  RFCs ([rfcs/](rfcs/README.md)), [RELEASING.md](RELEASING.md), [ROADMAP.md](ROADMAP.md),
  [MAINTAINERS.md](MAINTAINERS.md), [TRADEMARK.md](TRADEMARK.md) (draft), `CITATION.cff`, labels as
  code, OpenSSF Scorecard, DCO sign-off on pull requests.
- **Release**: the npm package is published from `cli/` (pre-releases under `next`), the Docker image
  goes to GHCR for amd64 and arm64, and the GitHub release carries `SHA256SUMS` and SPDX SBOMs.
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
  `doctor`, `dev`, `start`, `info`, `license status|verify`, `db status`, `upgrade --check`,
  `completion bash|zsh`, and `help <command>` for every command. `plugin install <folder|.tgz>`
  checks the id, `requires`, permissions and sha256, and never runs the plugin code. See
  [docs/cli.md](docs/cli.md).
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

- The first admin's token file was not written when its folder did not exist yet; the folder is now
  created.
- `/press/health` reported `ready: true` after a failed boot. It now reports `ready: false` and
  `bootFailed: true`.
- The Docker image ignores a loopback `PRESS_HOST` (as in `.env.example`), which made the container
  unreachable from the host while it reported healthy.
- `pnpm dev` no longer points to a token file that was not written.
- `node scripts/check-commits.mjs origin/main HEAD` accepts refs, as documented, not only SHAs.
- The release workflow published the private root package instead of `cli/`.
- Docs no longer describe `evals/scouts.mjs` and `evals/scouts.evals.yaml`, which never shipped.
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

[Unreleased]: https://github.com/aton-of-data/agentpress-core/compare/v1.5.0...HEAD
[1.5.0]: https://github.com/aton-of-data/agentpress-core/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/aton-of-data/agentpress-core/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/aton-of-data/agentpress-core/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/aton-of-data/agentpress-core/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/aton-of-data/agentpress-core/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/aton-of-data/agentpress-core/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/aton-of-data/agentpress-core/releases/tag/v1.0.0
