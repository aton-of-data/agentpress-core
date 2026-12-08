# Extending the platform

You change what an agent can do with small, separate pieces: a plugin, a blueprint, an eval suite,
a theme. You almost never change `packages/core`. This page tells you which piece fits which need.
Read it first, then the guide it points to.

## Which extension point?

| You need | Use | Where it lives | Guide |
|---|---|---|---|
| The agent calls an API or computes something | a **tool** in a plugin | `plugins/<id>/` | [first-plugin.md](first-plugin.md) |
| The agent reads a read-only API and you want no code | a **declarative HTTP tool** | `spec.tools` in a blueprint | [blueprint.md](blueprint.md#declarative-http-tools) |
| A fixed answer to a fixed question, with no model call | the `director` plugin's **plays** | `spec.plugins.director` in a blueprint | [../product.md](../product.md#closed-answers-the-director-plugin) |
| Clean, block or rewrite what comes in or goes out | a **hook** (`inbound`, `outbound`) | a plugin | [../plugins.md](../plugins.md#hooks) |
| Add a stable rule to the system prompt | a **`persona` hook** | a plugin | [../plugins.md](../plugins.md#hooks) |
| Customers write from a new place (webhook, bot API, mailbox) | a **channel** | a plugin with `inject: ['webServer']` | [channel.md](channel.md) |
| Answers from a search index a company already has | a **knowledge connector** (`retriever`) | a plugin | [knowledge-connector.md](knowledge-connector.md) |
| Answers from documents you can hand over | a **collection** | Studio → Conhecimento, or `knowledge:` in a blueprint | [../knowledge.md](../knowledge.md) |
| An agent that checks something outside on a schedule and speaks up only on news | a **scheduled agent**: job, findings, standing card | a plugin plus an `internal` agent | [scheduled-agent.md](scheduled-agent.md) |
| Act in a person's own account (calendar, tasks, mail) | a **connection** (OAuth, one click) | a plugin with `connection` | [external-account.md](external-account.md) |
| A way to sign in to Studio (SSO) | a **sign-in method** (`signIn`) | a plugin | [../plugins.md](../plugins.md#sign-in-methods-signin) |
| A plugin that only paying installations may use | a licence **`feature`** | a plugin in `ee/<id>/` | [../plugins.md](../plugins.md#paid-plugins-feature), [../../ee/README.md](../../ee/README.md) |
| A whole client in one file, for a product or a demo | a **blueprint** | `blueprints/` | [blueprint.md](blueprint.md) |
| Proof that the agent behaves | an **eval suite** | `evals/*.evals.yaml` | [evals.md](evals.md) |
| A client's colours, type and welcome text | the **theme** | `spec.theme` | [theming-and-languages.md](theming-and-languages.md) |
| Texts in another language | **catalogs** | `locales/`, `plugins/<id>/locales/`, `config/locales/` | [theming-and-languages.md](theming-and-languages.md), [../i18n.md](../i18n.md) |
| Share a plugin | a folder, a repository, a tarball | | [publishing-a-plugin.md](publishing-a-plugin.md) |
| A new product with its own identity and clients | a **product** | a new repository | [../product.md](../product.md) |
| Change routing, policy, storage, isolation, the HTTP layer | a **core** change | `packages/core/` | [../../CONTRIBUTING.md](../../CONTRIBUTING.md), [../architecture.md](../architecture.md) |

If two rows fit, take the one higher in the table. It is cheaper to maintain and easier to
review.

## What a plugin may and may not do

The rules are not style. `test/architecture.test.mjs` enforces them on every `pnpm test`, and
`CONTRIBUTING.md` explains why.

| A plugin may | A plugin may not |
|---|---|
| import `sdk.js`, its own files, `node:` modules | import another core module or another plugin |
| read its own settings, storage and account | read another plugin's settings, secrets or token |
| call out with `ctx.fetch` or `pluginFetch`, to hosts it declared | call a bare `fetch`, or write SQL |
| name tools `<id>_<verb>` | share a tool name with anyone |
| offer a service to other plugins on `ctx.press` | reach into another plugin's files |

One detail of the second row: the test reads the plugin id as a **string literal** in `kvGet`, `kvSet`,
`settingsFor`, `pluginFetch` and the like. Write `kvGet(tenant.id, 'my_plugin', key)`, not a variable.

Everything the model sends is untrusted input, and so is every byte from an external system. Check
types, clamp numbers, cap strings, and return `{ error }` when the model can recover.

## The order to read

1. [first-plugin.md](first-plugin.md): a tool, a setting, a permission and a test. Twenty minutes.
2. The guide for the piece you need.
3. [evals.md](evals.md): prove it with the agent, not only with unit tests.
4. [publishing-a-plugin.md](publishing-a-plugin.md), if it is for other people.

Complete, runnable plugins are in [`examples/plugins/`](../../examples/plugins/README.md). A
coding agent can do most of this work from the prompts in [`prompts/`](../../prompts/README.md).

## What is stable

The SDK exports, the plugin definition, the blueprint format 1, the public chat API and the
commands listed in [../stability.md](../stability.md). Everything else is internal and can change in
a MINOR release. A plugin that uses an internal API (the scheduled agents use `press.store`) says so
and pins the platform version it was tested on.
