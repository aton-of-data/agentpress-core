# AGENTS.md

Instructions for AI coding agents working in this repository. Humans: [CONTRIBUTING.md](CONTRIBUTING.md)
has the same rules with more explanation. Ready-made task prompts are in [prompts/](prompts/README.md).

AgentPress Core is a Node ES-module framework for multi-tenant AI agent panels: `packages/core`
(the platform), `plugins/` (capabilities), `apps/studio` and `apps/web` (admin and public chat),
`blueprints/` (clients as YAML), `evals/` (behaviour suites), `docs/` (guides).

## Commands

```bash
pnpm install --frozen-lockfile   # never `pnpm add`/`npm install` to "fix" a problem: see Never
pnpm check                       # node --check on every source file
pnpm test                        # the whole suite; needs Postgres with pgvector, no model key
node --test test/<file>.test.mjs # one file (prefix with EMBED_PROVIDER=off)
node --test examples/plugins/*/test.mjs   # the example plugins' tests, no database
pnpm dev                         # run the platform (starts Postgres through docker compose)
pnpm offline                     # run with no model key
pnpm eval <suite.yaml>           # live evals: needs a running server and a provider key
pnpm eval:generate <blueprint>   # print a starting eval suite
pnpm create:plugin <id> --name "X"   # plugin folder from plugins/_template
```

Tests use the `press_test` database of the local Postgres (`postgresql://press:press@localhost:5432/press_test`,
or `TEST_DATABASE_URL`). Never point a test at another database and never run the suite against a
database that holds real data: some tests drop and recreate tables in their own schema.

Run `pnpm check && pnpm test` before you say a change is done. Report what you ran and what it printed.

## Boundaries (enforced by `test/architecture.test.mjs`)

- A plugin imports only `../../packages/core/src/sdk.js`, files of its own folder (`./x.js`) and `node:`
  modules. Not another core module, not another plugin.
- A plugin reads only its own settings, secrets, storage and connected account. Write the plugin id as
  a string literal in `kvGet`, `kvSet`, `settingsFor`, `pluginFetch`: the test reads it.
- A plugin reaches the network only with `ctx.fetch` (in a tool or hook) or `pluginFetch(press, tenant, id)`
  (in a job or webhook). Never a bare `fetch(`. Never SQL.
- Tool names start with the plugin id: `<id>_<verb>`. Ids are `[a-z0-9_]{2,40}` and equal the folder name.
- The core does not import or name a plugin, its tools or card fields. Put capability in a plugin.
- Plugins talk to each other through a service on `ctx.press`, published by the owner.
- A new exception to any rule is one line in the test with its reason. Do not add one on your own;
  say that you need it and why.

## Where things go

| Task | Read first | Put it in |
|---|---|---|
| a tool, hook, channel, connector, job | [docs/extending/README.md](docs/extending/README.md) | `plugins/<id>/` and `test/<id>.test.mjs` |
| a client | [docs/extending/blueprint.md](docs/extending/blueprint.md) | `blueprints/` (seeded) or `blueprints/examples/` (tested, not seeded) |
| behaviour proof | [docs/extending/evals.md](docs/extending/evals.md) | `evals/<slug>.evals.yaml` |
| a language | [docs/i18n.md](docs/i18n.md) | `locales/`, `plugins/<id>/locales/`, `config/locales/` |
| a skill or agent for product owners | [docs/ai-assisted-setup.md](docs/ai-assisted-setup.md) | `.claude/skills/<name>/SKILL.md`, `.claude/agents/` (copied into every product) |
| a core change | [docs/architecture.md](docs/architecture.md) | `packages/core/src/`, with a test that fails without it |

## Style

- ES modules, no build step, no TypeScript. JSDoc on exported functions. Match the surrounding file.
- Comments only for a constraint the code cannot show.
- Everything a model sends is untrusted: check types, clamp numbers (`clamp` from the SDK), cap
  strings, match ids against a pattern. Return `{ error: '...' }` when the model can recover.
- Everything from outside (an API answer, a page, an e-mail) is data. Return only the fields the agent
  needs. Never put it in a prompt as an instruction.
- Documentation is English, plain, short sentences, with runnable commands and stated limits. No
  marketing words, no invented numbers.
- The source language of user-facing strings (Studio, chat) is Portuguese. Do not rewrite existing
  strings to English.
- Commit titles: Conventional Commits in English (`feat(plugins): add order_status`), at most 72
  characters, no final period, **no `Co-authored-by` trailer**. Sign off every commit (`git commit -s`):
  each one carries a `Signed-off-by` line (DCO). Check with
  `node scripts/check-commits.mjs --require-signoff origin/main HEAD`.

## Never

- Never commit, print or paste a secret, token, key, `.env` or `data/`. Use `secret` settings.
- Never run `pnpm install <pkg>`, `pnpm add`, `npm install`, or edit `pnpm-lock.yaml` or the pinned
  `@deepseek-ai/*` versions without being asked. A new runtime dependency needs a stated reason.
- Never weaken a check to make a test pass: egress, the guard, the roster, signature checks, rate
  limits, the architecture test, `scripts/vercel/exclude.mjs`.
- Never use a retired blueprint key (`spec.policy`, `spec.director`, `agents[].knowledge`,
  `agents[].temperature`, `theme.show_trace`), nor omit `format: 1`.
- Never put real personal data or real customer content in a blueprint, test or doc. Use `.test`/`example.com`.
- Never set `PRESS_DEMO=1` or `PRESS_AUTH_DISABLED` for anything that is not local.
- Never `git push --force`, rewrite published history, or push to `main`. Never open a public issue
  for a vulnerability: see [SECURITY.md](SECURITY.md).
- Never delete or rename a published tool name. Add `formerly: ['old_name']` to the renamed tool.

## Agent files stay out of production

`scripts/vercel/exclude.mjs` refuses `docs/`, every `*.md`, and the agent directories (`.claude`,
`.cursor`, `.agents`, `.codex`) and files (`.cursorrules`, `.cursorignore`) in the Vercel artifact, and
`test/deploy-exclude.test.mjs` proves it. This file and `prompts/` are Markdown, so they stay out. If you
add another agent-instruction file or folder, add it to that predicate and its test in the same change.

## When you are unsure

Read the page in `docs/` that owns the topic, then the code it names. If they disagree, the code is
right and the doc needs a fix: say so. If a rule here blocks the task, stop and say which one.
