# Contributing

Thank you for helping. Pick the layer that matches what you want to change. You do not need to
understand the layers below it.

| You want to... | Change | Read |
|---|---|---|
| fix a typo, improve a guide | `docs/`, `README.md` | |
| add a capability (an API, a channel, a filter, a connector) | a plugin in `plugins/` | [docs/extending/](docs/extending/README.md) |
| share a client template | a blueprint in `blueprints/examples/` | [docs/extending/blueprint.md](docs/extending/blueprint.md) |
| change routing, policy, storage, security | `packages/core/` | [docs/architecture.md](docs/architecture.md) |
| let a coding agent help | [AGENTS.md](AGENTS.md), [prompts/](prompts/README.md) | |
| propose a change to the contract, a boundary or the governance | an RFC in `rfcs/` | [rfcs/README.md](rfcs/README.md) |
| start a product on the platform | nothing here: a new repository | [docs/product.md](docs/product.md) |

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems are not
reported in public issues: see [SECURITY.md](SECURITY.md). How decisions are made:
[GOVERNANCE.md](GOVERNANCE.md). Why the project is built the way it is:
[docs/decisions/](docs/decisions/README.md). Issues are labelled as `.github/labels.yml` lists;
a new issue starts as `needs-triage`.

## Setup

You need Node 22.19 or later (or 24), pnpm and Docker for Postgres.

```bash
git clone https://github.com/aton-of-data/agentpress-core.git
cd agentpress-core
nvm use && pnpm install --frozen-lockfile
docker compose up -d postgres    # or let `pnpm dev` start it
pnpm dev                         # the full platform with the sample clients
pnpm check && pnpm test          # syntax, then the suite
```

`pnpm test` runs on the `press_test` database of the local Postgres and creates it if it is missing.
Set `TEST_DATABASE_URL` to use another; CI does. No test needs a model key. `pnpm offline` runs the
platform with no key at all.

## The boundaries

`test/architecture.test.mjs` enforces these on every `pnpm test`. They are what lets a plugin be
reviewed in minutes and the core change without breaking plugins.

| Rule | Why |
|---|---|
| A plugin imports `packages/core/src/sdk.js`, its own files and `node:` modules. Nothing else | The SDK is the contract. Anything else can change without notice |
| A plugin reads only its own settings, secrets, storage and connected account | One plugin cannot read another's credentials |
| A plugin reaches the network only through `ctx.fetch` or `pluginFetch`, and never writes SQL | Egress is checked against declared hosts; isolation lives in the core |
| A tool name starts with the plugin id (`<id>_<verb>`) | Tool names share one global namespace |
| The core does not import or name a plugin, its tools or its card fields | A plugin can be removed without a core change |

A new exception is one line in that test, with its reason, and needs a maintainer's review. The test
reads the plugin id as a string literal in `kvGet`, `kvSet`, `settingsFor` and similar calls, so write
`'my_plugin'`, not a variable.

## Commits

Commit titles follow [Conventional Commits](https://www.conventionalcommits.org/), in English:

```
type(scope): subject
```

| Type | Use for | Example |
|---|---|---|
| `feat` | a new capability | `feat(plugins): add the order_status example` |
| `fix` | a bug fix | `fix(core): refuse a redirect on plugin egress` |
| `docs` | documentation only | `docs(extending): explain the standing card` |
| `test` | tests only | `test: cover the signature check of channel_hooks` |
| `refactor` | no behaviour change | `refactor(http): split the cron route` |
| `perf` | faster, same behaviour | `perf(knowledge): fuse results in one pass` |
| `build` | dependencies, scripts that build | `build: bump the pinned harness together` |
| `ci` | workflows | `ci: add the commit title check` |
| `chore` | anything else that is not shipped | `chore: update .editorconfig` |
| `style` | formatting only | `style: fix indentation in sdk.js` |
| `revert` | undo an earlier commit | `revert: undo the cache change` |

Rules:

- The subject is lower case, in the imperative ("add", not "added"), without a final period, and the
  whole title is at most 72 characters.
- The scope is optional: a folder or area such as `core`, `studio`, `plugins`, `extending`.
- A breaking change adds `!` after the type or scope (`feat(sdk)!: remove the old kv signature`) and a
  `BREAKING CHANGE:` line in the body that says how to migrate. It needs a MAJOR version.
- Explain **why** in the body when it is not obvious. The diff shows what.
- **No `Co-authored-by` trailers.** One commit, the author who wrote it.
- Squash `fixup!` and `squash!` commits before you ask for review.
- **Sign off every commit** (see [Sign-off](#sign-off)).

`scripts/check-commits.mjs` checks every commit of a pull request, and the `commits` workflow runs it.
Run it yourself:

```bash
node scripts/check-commits.mjs origin/main HEAD
node scripts/check-commits.mjs --require-signoff origin/main HEAD   # what CI runs
```

### Sign-off

Every commit of a pull request needs a `Signed-off-by: Your Name <you@example.com>` line. This is the
[Developer Certificate of Origin](https://developercertificate.org) (DCO). By adding it you state that
you wrote the change, or have the right to submit it, under the project's Apache-2.0 licence. It is
not a contributor licence agreement and you keep your copyright.

Git adds the line for you:

```bash
git commit -s -m "fix(core): refuse a redirect on plugin egress"
```

Use your real name and an e-mail address you control. To sign commits you already made:

```bash
git rebase --signoff origin/main        # every commit of the branch
git commit --amend -s --no-edit         # only the last one
```

The `commits` workflow fails a pull request with a commit that has no sign-off. A sign-off is not a
cryptographic signature (`git commit -S`); the two are independent.

## Pull request checklist

The template asks the same questions. In short:

- [ ] `pnpm check && pnpm test` pass. CI runs both on Node 22.19 and 24 against `pgvector/pgvector:pg17`.
- [ ] A behaviour change has a test that fails without it. A change to isolation, auth, policy or
      egress has one in `test/security.test.mjs` or `test/http.test.mjs`.
- [ ] A plugin follows [the checklist](docs/extending/publishing-a-plugin.md#before-you-publish):
      prefixed tools, least permissions, secrets typed `secret`, arguments checked, a test, and OAuth
      through `connection` rather than a pasted key.
- [ ] The boundaries above still pass without a new exception, or the exception is justified.
- [ ] No new runtime dependency without a reason in the description.
- [ ] A blueprint uses `format: 1`, no retired key, no secret and no real personal data.
- [ ] Documentation is updated, in English. A user-visible change or a change to the contract adds a
      line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md).
- [ ] Every commit title passes `node scripts/check-commits.mjs origin/main HEAD`, and every commit is signed off (`git commit -s`, [DCO](https://developercertificate.org)).

## Tests

| Command | What |
|---|---|
| `pnpm test` | the whole suite, against Postgres |
| `node --test test/<file>.test.mjs` | one file (set `EMBED_PROVIDER=off` so no model is downloaded) |
| `node --test examples/plugins/*/test.mjs` | the example plugins' own tests, no database |
| `pnpm check` | `node --check` of every source file |
| `pnpm eval <suite.yaml>` | live evals: needs a running server and a provider key. Not in CI |

Test style: `node:test` and `node:assert/strict`, no framework. A test that needs a client uses
`testStore()` from `test/helpers.mjs`, which makes a throwaway schema. A test of plugin code uses a
stand-in context unless it is proving the core's behaviour (permissions, settings layers).

## Style

ES modules, no build step. JSDoc types on exported functions. Comments only for a constraint the code
cannot show. Match the surrounding file. Documentation is plain: short sentences, runnable commands,
and limits stated, not hidden.

User-facing strings (Studio, chat, prompts) have Portuguese as their source language and are
translated through catalogs: [docs/i18n.md](docs/i18n.md).
