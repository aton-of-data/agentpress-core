# The CLI: `agentpress-core`

One command creates a product and helps you run it. It has no runtime dependencies and
works from `npx`, so nothing is installed globally.

```bash
npx agentpress-core new my-app          # create (asks what it needs in a terminal)
cd my-app && pnpm install
npx agentpress-core doctor              # what is missing, with the fix
pnpm dev
```

The package installs two binaries, `agentpress-core` and `agentpress`; use whichever you
prefer (`npx agentpress-core ...` needs the long one). `pnpm create:product` and
`pnpm create:plugin` in the repository run the same generators (`scripts/create.mjs`).

Exit codes: `0` ok, `1` a failure or a refusal (a path that exists, a missing project, a failed
check), `2` a usage mistake (unknown command or flag, invalid value). `NO_COLOR` and a pipe
turn colour off. Commands marked **project** run in a folder with `config/product.yaml`, or any
folder below it.

## new

```
agentpress-core new [dir] [--name] [--slug] [--language pt-BR|en|es] [--provider ...]
                    [--preset minimal|support|sales|all] [--plugins id,id] [--timezone IANA]
                    [--package-manager pnpm] [--no-install] [--no-git] [--yes]
```

Creates the project through the same code as `pnpm create:product`, writes `.env`, runs
`pnpm install` and `git init` (no commit), and prints the next steps. In a terminal it asks for
whatever you did not pass; `--yes`, or no terminal, uses flags and defaults (the folder is then required).

| Flag | Default | Meaning |
|---|---|---|
| `--slug` | the folder name, made into a slug | machine name and chat slug (`/c/<slug>`); `[a-z0-9-]`, 2 to 41 characters |
| `--name` | the slug, in title case | name shown in Studio |
| `--language` | `en` | language of the panel and of new clients |
| `--provider` | `deepseek` | `deepseek`, `anthropic`, `openai`, `gemini`, `openrouter`, `local` or `none` |
| `--preset` | `support` | which plugin folders are copied (below) |
| `--plugins` | none | extra plugin ids; what they need comes with them |
| `--timezone` | not written | IANA name, validated; written to `config/product.yaml` as `timezone` |
| `--package-manager` | `pnpm` | the only one supported (workspace, overrides and lockfile are pnpm's) |
| `--no-install`, `--no-git` | | skip `pnpm install` / `git init` (git is also skipped inside an existing repository) |

**Keys.** The CLI never asks for or prints an API key. `.env` is the platform's `.env.example`
with the `DATABASE_URL` default, and the chosen provider's variable name uncommented and left
empty (for example `ANTHROPIC_API_KEY=`); the other providers stay commented. The file is
created private (`0600`) and is git-ignored.

**Presets.** Plugin folders left out are not copied at all (not just switched off), and tests
that import them are dropped with them.

| Preset | Plugins |
|---|---|
| `minimal` | content_guard, pii_redact, greeting, knowledge, http_tools, datetime, calculator, observability, human_handoff |
| `support` | minimal + business_hours, lead_capture, kanban, channel_whatsapp, director |
| `sales` | support + meetings, google_calendar, prospecting |
| `all` | every shipped folder, including the cloud knowledge connectors, tenders and demo_business_api |

Dependencies: `meetings` needs `kanban`; `prospecting` and `tenders` need `kanban` and `meetings`.
`plugins/_template` always ships. Which preset a product started from is in `package.json`
(`agentpress.preset`).

```bash
agentpress-core new shop --name "Shop AI" --provider anthropic --preset sales --timezone America/Sao_Paulo --yes
agentpress-core new bot --yes --no-install --no-git --plugins pinecone
```

Refusals: a folder that exists and is not empty (nothing is written), a folder inside the
platform source, an invalid slug, language, provider, preset, time zone or plugin id.

## plugin (project)

`agentpress plugin <id> [--name "Name"]` copies `plugins/_template` to `plugins/<id>` with the id
and the tool-name prefix filled in. The id is `[a-z][a-z0-9_]{1,39}`, must not already exist and
must not be a word the core uses. Then edit it and run `agentpress check` (guide: [plugins.md](plugins.md)).

## add (project)

`agentpress add <plugin...>` copies shipped plugins from the installed package into the
project, with the plugins they need and the platform tests that were left out for lack of
them. A plugin already in the project is left untouched. `agentpress add --list` shows the shipped
plugins and the presets.

```bash
agentpress add meetings      # also adds kanban, and test/kanban.test.mjs comes back
```

Restart the app and enable the plugin per client in Studio.

## blueprint (project)

`agentpress blueprint <slug> [--name "Name"] [--language pt-BR|en|es] [--example]` writes a
valid format-1 starter client to `blueprints/<slug>.yaml` (or `blueprints/examples/` with
`--example`, which is not loaded at boot) and validates it with the project's own validator.
It refuses to overwrite. Format: [blueprints.md](blueprints.md).

## eval (project)

- `agentpress eval generate [blueprint.yaml] [--out file]` prints a starting suite for a blueprint
  (default: the product's own client), or writes it with `--out` (inside the project, never over a file).
- `agentpress eval run [suite.yaml] [--judge --only x --url u --site s --repeat n --concurrency n --gap-ms n --allow-side-effects]`
  runs a suite against a live server (default: the only `evals/*.evals.yaml`). See [evals.md](evals.md).
- `agentpress eval retrieval label <queries.txt> [--site s --k n --sources a,b]` prints judgment candidates (JSONL) to label
- `agentpress eval retrieval check <labels.jsonl> [--gate recall@5:0.8 ... --fix --drift-only --max-drift 0.05 --baseline f --save-baseline f]`
  checks every label for chunk drift, then scores retrieval. `--fix` rewrites the file with the re-anchored labels.
- `agentpress eval retrieval corpus` prints the live corpus in the retrieval-eval format.
  These talk to a running server with the admin token. See [evals.md](evals.md#retrieval-evals-and-chunk-drift).

## check (project)

`node --check` on every source file (core, apps, scripts, evals, plugins), `config/product.yaml`,
and every blueprint (format and spec), with the project's validators. Exit 1 on any failure.

## doctor

`agentpress doctor [--json]` checks, each with a fix when it fails: Node version (22.19+), pnpm
(or corepack), the project and `config/product.yaml`, `.env`, which provider variables are set
(by name only; values and passwords are never printed, the database URL is shown as
`host:port/name`), Docker, Postgres reachable and accepting the login, the `vector` extension, the
port (`PRESS_PORT`, default 8787) and `test/architecture.test.mjs`. Warnings do not change the exit code; a
failure exits 1. It works outside a project too (it then reports the project as missing).

## dev, start, info (project)

- `agentpress dev [--offline] [--prod]` runs `scripts/dev.mjs`: creates `.env`, starts the local Postgres
  with Docker when needed, prints the Studio URL and the first admin token.
- `agentpress start [--offline]` is `dev --prod`: no demo API, no private URLs.
- `agentpress info [--json]` shows the identity, preset, plugins, blueprints and the provider variables set.

## help and version

`agentpress help [command]`, `agentpress <command> --help`, `agentpress --version`. A mistyped
command or flag exits 2 and suggests the closest one.

## How the package is built

The published package is `cli/` (name `agentpress-core`). `prepack` copies the platform files a product
is made of into `cli/template/` (what `pnpm create:product` copies, minus the tests that cannot survive in a product),
renaming the files npm drops from tarballs (`.gitignore`, `.npmrc`, `pnpm-lock.yaml`) to `_dot_*`; the generator gives them their
names back. `postpack` removes the folder. So a product made from the tarball is byte-identical to one made from the
repository (`test/cli.test.mjs` checks it). Publish from `cli/`: `npm publish` (access public, provenance on).
