# The CLI: `agentpress-core`

One command creates a product and helps you run it. It has no runtime dependencies and
works from `npx`, so nothing is installed globally.

```bash
npx agentpress-core setup               # one command: create here and put online (Vercel + Neon)
npx agentpress-core new my-app          # or create to work locally (asks what it needs in a terminal)
cd my-app                               # `new` already ran pnpm install (unless --no-install)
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
`pnpm install` and `git init` (no commit), and prints the next steps. The project includes
`AGENTS.md`, `CLAUDE.md` and the coding-agent skills in `.claude/` ([ai-assisted-setup.md](ai-assisted-setup.md)). In a terminal it asks for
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
`install` and `list` are actions, so a new plugin cannot be called by those words.

### plugin install

`agentpress plugin install <folder | file.tgz> [--force]` copies a plugin made elsewhere into
`plugins/<id>`. It never runs the plugin's code. In order:

1. The id comes from the literal `id:` in `index.js` (for a folder without one, from the folder name).
   It must match `[a-z0-9_]{2,40}` and not start with `_`. The folder must have an `index.js`.
2. A plugin that is already in the project is not overwritten; `--force` replaces it.
3. `requires` is read from `index.js` and checked with the project's own `packages/core/src/semver.js`
   against the project's platform version. A plugin that does not fit, or has a malformed range, is
   refused with the reason; `--force` installs it anyway (the core skips it at boot).
4. It prints the declared `permissions` (`network:<host>`, `storage`, ...) so you see what the plugin can
   reach, and a `sha256`: for a folder, the hash of the sorted paths and file contents (`node_modules`
   and `.git` left out); for a `.tgz`, the hash of the archive file. Compare it with the one the author
   publishes.
5. Symbolic links and special files are refused. An archive with an absolute path or `..` is refused
   before anything is extracted. A `.tgz` is extracted in a temporary folder that is removed afterwards.

```bash
agentpress plugin install ../acme/order_status          # a folder
npm pack @acme/press-order-status                        # npm's own download, then:
agentpress plugin install ./acme-press-order-status-1.0.0.tgz
```

Limits:
- Local sources only. There is no npm-registry install: run `npm pack <package>` and give the `.tgz`.
- `.tgz` needs `tar` on the PATH (macOS and Linux have it; on Windows use WSL).
- The archive may hold the plugin at its top or in one top folder (`package/`, as `npm pack` makes).
- A plugin from the repository's `examples/plugins/` imports the SDK from one folder deeper; the install
  rewrites that one import to the project's path and says so.
- The check is a review aid, not a sandbox: read the code before you enable the plugin. Then run
  `agentpress check` and `node --test test/architecture.test.mjs`, restart, and enable it per client in Studio.

### plugin list

`agentpress plugin list [--json]` shows each plugin of the project: id, version, `requires`, whether it
is on by default (`defaultEnabled`) and its permissions; an incompatible one is marked. It reads
`index.js` as text with a conservative regex and never imports it (importing would run its code), so it
sees only plain literals. A value built by code shows as `?` (or is missing). Comment lines are ignored.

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

## license (project)

- `agentpress license status [--key <key>] [--json]` reads the key from `--key`, else `PRESS_LICENSE_KEY`
  in the environment or `.env`, and verifies it with the project's `packages/core/src/edition.js`
  (`readLicense`, offline). It prints the edition, the project and agent caps (`unlimited` for none),
  features, expiry (and whether it is in the grace period) and the problem when the key is not accepted.
- `agentpress license verify <key> [--json]` does the same for a key you pass.
- `agentpress license report` prints the Enterprise usage report as JSON (the same fields as the
  check-in, plus `generatedAt`; see [telemetry.md](telemetry.md)). It reads `DATABASE_URL` directly, so
  it needs no running server and no admin token. It stores the instance id in `press_settings` if
  there is none yet. Studio gives the same file: Configuração da rede → Licença e edição.

The key is never printed. With no key the edition is Community (exit 0). A key that is not accepted
exits 1 and the installation stays on Community. Editions: [editions.md](editions.md).

```bash
agentpress license status
agentpress license verify apl2.<payload>.<ed25519>.<ml-dsa-65>
```

## db (project)

`agentpress db status [--json]` connects with `DATABASE_URL` (environment or `.env`) through the project's
own `pg` and changes nothing. It prints the schema version recorded in `press_schema_migrations`, the
latest version this platform knows (`latestVersion` in `packages/core/src/migrations.js`), and the number
of tenants and of agents (counted in the tenants' drafts). Behind means the app applies the pending
migrations on its next start; ahead (exit 1) means a newer platform migrated the database, so upgrade the
platform and do not downgrade. A database with no tables yet reports version 0. When Postgres cannot be
reached it exits 1 with the host, port and database name (never the password) and the likely fix. It needs
`pnpm install` first, and does not run migrations: there is no `db migrate`.

## upgrade (project)

`agentpress upgrade --check [--json]` compares the platform version of the project
(`packages/core/package.json`; it warns if `package.json` `agentpress.platform` disagrees) with the
platform release this CLI carries, and prints what to do. It makes no network call and changes no file.
Exit 0 when current or when the project is newer than the CLI; exit 1 when an upgrade is available, so a CI
job can use it. The steps it prints are those of [product.md](product.md) ("Taking platform updates") and
`prompts/upgrade-platform.md`. It cannot see releases newer than the installed CLI: use
`npx agentpress-core@latest upgrade --check` to compare with the newest package.

## completion

`agentpress completion bash|zsh` prints a completion script for commands, actions and flags, generated from
the command table. It works outside a project.

```bash
source <(agentpress completion bash)                 # bash: add it to ~/.bashrc
agentpress completion zsh > ~/.zfunc/_agentpress     # zsh: ~/.zfunc must be in fpath, then compinit
```

## doctor

`agentpress doctor [--json]` checks, each with a fix when it fails: Node version (22.19+), pnpm
(or corepack), the project and `config/product.yaml`, `.env`, which provider variables are set
(by name only; values and passwords are never printed, the database URL is shown as
`host:port/name`), Docker, Postgres reachable and accepting the login, the `vector` extension, the
port (`PRESS_PORT`, default 8787) and `test/architecture.test.mjs`. Warnings do not change the exit code; a
failure exits 1. It works outside a project too (it then reports the project as missing).

## setup

```
npx agentpress-core setup [--name <name>] [--region gru1] [--no-deploy | --deploy] [--new-code]
```

The one-command install. In an empty folder it creates the project there (the `new` generator,
no question: pt-BR when the system language is Portuguese, else en; no starter client, so every
client is created in Studio), in any other folder that is not
a project it uses `./agentpress`, inside a project it uses that project. Then: Vercel login (the only
human step: confirm in the browser; without a terminal it stops with the command to run), Vercel
project, Neon database, `PRESS_SECRET` and a 72-hour one-time `PRESS_SETUP_CODE` sent as sensitive
variables on stdin, deploy, `PRESS_PUBLIC_URL`. It ends with the first-access link only. Re-running
resumes and redoes nothing. Messages are in Portuguese when the system language is, else English.
Details: [deployment.md](deployment.md#vercel--neon).

## dev, start, info (project)

- `agentpress dev [--offline] [--prod]` runs `scripts/dev.mjs`: creates `.env`, starts the local Postgres
  with Docker when needed, prints the Studio URL and the first admin token.
- `agentpress start [--offline]` is `dev --prod`: no demo API, no private URLs.
- `agentpress info [--json]` shows the identity, preset, plugins, blueprints and the provider variables set.

## help and version

`agentpress help [command]`, `agentpress <command> --help`, `agentpress --version`. Every command has a usage line,
its options and examples. A mistyped
command or flag exits 2 and suggests the closest one.

## How the package is built

The published package is `cli/` (name `agentpress-core`). `prepack` copies the platform files a product
is made of into `cli/template/` (what `pnpm create:product` copies, minus the tests that cannot survive in a product),
renaming the files npm drops from tarballs (`.gitignore`, `.npmrc`, `pnpm-lock.yaml`) to `_dot_*`; the generator gives them their
names back. `postpack` removes the folder. So a product made from the tarball is byte-identical to one made from the
repository (`test/cli.test.mjs` checks it). Publish from `cli/`: `npm publish` (access public, provenance on).
