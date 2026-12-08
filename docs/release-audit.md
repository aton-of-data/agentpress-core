# Release audit

Date: 2026-12-08. Scope: `agentpress-core` at version 1.2.0, branch `chore/deps-and-agent-kit` at commit
`b1388e1` (PR #5), 28 commits reachable from all refs. The tree was clean when the audits ran. The
branch was rewritten twice while the audit was running, so the fresh clone (D) and the history scan (B)
were repeated on `b1388e1`.

| Audit | Status |
|---|---|
| A. Licences of production dependencies | Pass, with two items to review |
| B. Secrets in git history and tracked files | Pass, no scanner available |
| C. Personal data in tracked files | Pass, with three items to review |
| D. Fresh-clone replicability | Pass |
| E. Broken relative links in Markdown | Pass |
| F. Release hygiene for an open-source launch | One item to decide before publishing to npm |

## Publication follow-up

This report records the original audit snapshot. Later changes added the Enterprise licence
reference to the npm metadata and shipped `NOTICE` with the tarball. The package still includes
`ee/`, whose licence remains a draft. See [1.2.0 publication status](../RELEASING.md#120)
for the missing tag, registry version and remaining gate.

## A. Licences of production dependencies

Commands:

```bash
pnpm licenses list --prod --json
pnpm why @img/sharp-libvips-darwin-arm64 --prod
```

600 package versions (590 at 1.0.0), grouped by licence:

| Licence | Package versions |
|---|---|
| MIT | 505 |
| Apache-2.0 | 57 |
| BSD-3-Clause | 16 |
| ISC | 11 |
| MPL-2.0 | 3 |
| BSD-2-Clause | 2 |
| LGPL-3.0-or-later | 1 |
| 0BSD, BlueOak-1.0.0, Python-2.0, Unlicense, (MIT OR CC0-1.0) | 1 each |
| GPL, AGPL, SSPL, UNLICENSED, unknown | 0 |

Items already known:

| Package | Licence | Notes |
|---|---|---|
| `@img/sharp-libvips-darwin-arm64@1.3.4` | LGPL-3.0-or-later | A prebuilt libvips binary, an optional platform package of `sharp@0.35.5`. Two paths pull `sharp` in: `@deepseek-ai/dsh-attachment-local` and `@huggingface/transformers`. It is dynamically linked and not modified. `NOTICE` names it. `NOTICE` mentions only the `@huggingface/transformers` path; the harness path is the second one. |
| `@deepseek-ai/libreoffice-kit`, `-darwin-arm64`, `-wasm` (`0.2.3`) | MPL-2.0 | File-level copyleft. Not modified or vendored here. `NOTICE` names them. |
| `argparse@2.0.1` | Python-2.0 | Permissive. Listed because the name is unusual. |

The list is for the platform this was run on (macOS arm64). On Linux, pnpm installs the matching
`@img/sharp-libvips-linux-*` packages, which have the same licence. The `@deepseek-ai/dsh` packages are a
pinned pre-release (`0.2.2-rc.5`); their licence field was read as the registry gives it.

The `ee/` folder of this repository is not a dependency and is not in that list. It has its own draft
licence:

- `ee/LICENSE` is the "AgentPress Enterprise Licence (DRAFT)". It says a lawyer must review it before the
  first release that contains `ee/`. Its copyright line still reads `[LICENSOR NAME]`.
- `NOTICE` says the `ee/` folder is under that licence and that production use needs a licence key or
  agreement. Pass.
- `README.md`, section "Licence", says the `ee/` folder is under its own source-available licence
  (`ee/LICENSE`, a draft) and that everything else is Apache-2.0. Pass. The badge at the top of the README
  shows Apache-2.0 only.

## B. Secrets in git history and tracked files

Commands:

```bash
git rev-list --all | wc -l            # 28 commits
git log -p --all > history.txt        # 65740 lines
grep -oE 'sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_|xox[baprs]-[A-Za-z0-9-]{8,}|BEGIN [A-Z ]*PRIVATE KEY|AIza[0-9A-Za-z_-]{30,}' history.txt
grep -niE '(password|passwd|secret|api_?key|token)["'"'"']? *[:=] *["'"'"']?[A-Za-z0-9_/+.-]{8,}' history.txt   # 88 distinct lines
git ls-files -z | xargs -0 grep -nIoE '<the same key patterns>'    # tracked files, working tree
git ls-files | grep -iE '(^|/)(data/|logs/|\.env($|\.)|.*\.pem$|.*\.key$|.*\.sqlite|.*\.db$|.*\.sql$|.*dump|.*\.p12|id_rsa)'
git log --all --diff-filter=A --name-only --format= | grep -iE '<the same file patterns>'   # files ever added
which gitleaks trufflehog
```

`gitleaks` and `trufflehog` are not installed (`which` found neither). Nothing was installed, so no
scanner ran. This stays an open item.

Hits for key patterns. All are placeholders used by tests of the redaction code:

| Where | Value | Verdict |
|---|---|---|
| `test/cli.test.mjs` | `sk-never-printed-123`, `sk-hidden-value-456` | Placeholder. The test proves the CLI does not print them. |
| `test/core.test.mjs`, `test/evals.test.mjs`, `test/telemetry.test.mjs`, `packages/core/src/evals.js` | `sk-proj-AbC123xyz987TESTKEY0000...`, `AKIAIOSFODNN7EXAMPLE` (AWS documentation value), `ghp_0123456789abcdefghijABCDEFGHIJ0123` | Placeholder test input for `redact`. |
| `packages/core/src/telemetry.js` | `github_pat_` inside the `SECRET_VALUE` regex | The redaction pattern, not a token. |
| `docs/release-audit.md` (this file, in the history too) | the same strings | They quote the patterns above. |

The 88 lines from the assignment pattern are code reading environment variables, test fixtures such as
`s3cret-for-test`, `LEGACY-SECRET`, `ya29.tok`, and docs examples such as `change-me-please-1` and
`your-key-here`. None is a real value.

Other findings:

- No private key block, no `xox` token, no `AIza` key, in history or in the tree.
- `.env.example` is the only tracked file that matches the "should not be public" patterns. It holds
  `DEEPSEEK_API_KEY=` empty, every other key commented out or empty, and a `DATABASE_URL` for the local
  compose database (`press:press@localhost`). No real value.
- No `data/`, `logs/`, `.pem`, `.key`, `.sqlite`, `.db`, `.sql` or dump file is tracked or was ever
  added in any commit. `data`, `logs` and `.env` are ignored by git.
- Authors and committers: `aton-of-data` (24 commits, a `users.noreply.github.com` address) and
  `dependabot[bot]` (4 commits, committed by GitHub `noreply`). No personal address.

Limit: a pattern search finds known formats only. Run a dedicated scanner on the repository before the
first public release (open item 4).

## C. Personal data in tracked files

Commands (398 tracked files):

```bash
git ls-files -z | xargs -0 grep -hIoE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'   # then drop example.com/.test/.local/.example
git ls-files -z | xargs -0 grep -nIE '\b[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}\b|\b[0-9]{2}\.[0-9]{3}\.[0-9]{3}/[0-9]{4}-[0-9]{2}\b'
git ls-files -z -- ':!pnpm-lock.yaml' | xargs -0 grep -nIoE '\b[0-9]{11}\b|\b[0-9]{14}\b'
git ls-files -z -- ':!pnpm-lock.yaml' | xargs -0 grep -nIoE '(\+55|\+1|\(\s?[0-9]{2}\s?\))[ -]?9?[0-9]{4}[ -]?[0-9]{4}|\+?[0-9]{2} ?\(?[0-9]{2}\)? ?9?[0-9]{4}-[0-9]{4}'
```

| Kind | Result | Verdict |
|---|---|---|
| E-mail on `example.com`, `.test`, `.local`, `.example` | Most of the 108 distinct addresses | Allowed by AGENTS.md. |
| E-mail on other domains | In tests: `ex.com` (48 uses), `acme.com` (36), `x.com` (8), and `plug.com`, `c.com`, `r.com`, `b.com`, `b.co`, `parts.com`, `agency.com`, `nowhere.com`, `empresa.com`, `p.iam.gserviceaccount.com` | Test fixtures with local names such as `ana@ex.com`. Not real people, but the domains are not reserved. Optional: move them to `example.com`. Same as 1.0.0. |
| E-mail with a mail provider or a real-looking company | `ana@gmail.com`, `sol@gmail.com` in `test/sdr.test.mjs`, `test/scouts.test.mjs`; `zefiro*` domains and `golpe.com.br` in `test/sdr.test.mjs`; `a@bq.com.br`, `ceo@bq.com.br`, `a@banco.com.br` in `test/sdr.test.mjs`; `contato@outra.com.br` in `test/scouts.test.mjs`; `ana@suaempresa.com.br` in `plugins/meetings/index.js`; `ana@mail.lojas-sol.com.br` in `plugins/meetings/company.js` | Still there, as at 1.0.0, except the bank name: `BANCO DO BRASIL` and `bb.com.br` no longer appear. The `gmail.com` addresses are generic. `zefiro` may be a real company name. `suaempresa.com.br` and `lojas-sol.com.br` look like examples but are not reserved. |
| CPF-shaped numbers | `123.456.789-09` in `packages/core/src/evals.js` and four tests | Common sample number, used to test redaction. |
| CNPJ-shaped numbers | `12.345.678/0001-9x`, `00.000.000/0001-9x`, `11222333000181`, `12345678000195`, `11111111111111`; and `76276849000154` in `test/scouts.test.mjs` | Samples used to test validation. New to review: `76276849000154` is a valid-looking number used as a public procurement body (`PREFEITURA`) in a tender fixture. It may belong to a real entity. It is public data, not a person, but a made-up number would be safer. |
| Phone numbers | Tests: `(11) 99999-0001`, `11999999999`, `(11) 98888-7777`, `(11) 91234-5678`. Blueprints and screenshots script: `+55 19 90000-0102`, `(19) 3000-0102`, `+55 41 90000-0101`, `(41) 3000-0101`, `+55 11 90000-0103`, `+55 11 90000-0001` | The blueprint numbers were already changed to the `90000-01xx` and `3000-01xx` ranges. The test numbers are fictional patterns; a real person could in theory own any of them. |
| Maintainer identity | `@aton-of-data` in `MAINTAINERS.md` and `.github/CODEOWNERS` | A public GitHub login the maintainer chose to publish. No e-mail address. |

Items from the 1.0.0 "to review" list that are still there: the non-reserved test domains, the `gmail.com`
and `zefiro*` addresses, `suaempresa.com.br`, `lojas-sol.com.br`, and the test phone numbers. Gone: the
real bank name. No real name, personal address or document number was found. This is a pattern search,
not a review of every line of prose and blueprints.

## D. Fresh-clone replicability

The repository now has an `origin` remote. The test used a `git clone` of the local path, at `b1388e1`,
in a scratch directory outside the repository.

Commands:

```bash
git clone -q <path-to-agentpress-core> fresh
psql postgresql://press:press@localhost:5432/postgres -c 'CREATE DATABASE press_test_fresh'
psql postgresql://press:press@localhost:5432/press_test_fresh -c 'CREATE EXTENSION IF NOT EXISTS vector'
cd fresh
pnpm install --frozen-lockfile
pnpm check
TEST_DATABASE_URL=postgresql://press:press@localhost:5432/press_test_fresh EMBED_PROVIDER=off node scripts/test.mjs
EMBED_PROVIDER=off node --test examples/plugins/*/test.mjs
```

| Step | Result | Time |
|---|---|---|
| `pnpm install --frozen-lockfile` | exit 0 (the pnpm store was warm) | 3 s |
| `pnpm check` | exit 0; i18n check: `en` and `es` 2770 of 2770 texts, 0 without translation, 4 unused | 10 s |
| `scripts/test.mjs` | exit 0, 365 tests, 365 pass, 0 fail, 0 skipped | 88 s |
| `examples/plugins/*/test.mjs` | 11 tests, 11 pass, 0 fail | a few seconds |

The database `press_test_fresh` was dropped afterwards (`DROP DATABASE IF EXISTS press_test_fresh WITH
(FORCE)`). Only the databases that existed before remain. The database `press` was never used by a test.
The clone was deleted.

Limits: the install time depends on a warm store. The suite ran against Postgres with pgvector on
`localhost:5432` and `EMBED_PROVIDER=off`. Node was v22.23.3 and pnpm 12.23.0, not the full CI matrix.

## E. Broken relative links in Markdown

Commands: a short Node script (kept outside the repository) read every `*.md` file listed by
`git ls-files`, removed code fences and inline code, and checked that each relative link target exists.
For links with `#anchor` to a Markdown file, it also checked the anchor against the headings of the
target, using GitHub's slug rules (lower case, punctuation dropped, spaces to hyphens).

93 files, 799 relative links, 0 broken files, 0 broken anchors. The broken link of 1.0.0
(`docs/evals.md` to `evals/scouts.evals.yaml`) is gone.

Limits: reference-style links (`[text][ref]`) and `https://` addresses were not checked. Anchors that
come from HTML ids other than `<a name>` or `<a id>` would be reported as broken; none were.

## F. Release hygiene for an open-source launch

Commands:

```bash
ls LICENSE NOTICE README.md CONTRIBUTING.md CODE_OF_CONDUCT.md SECURITY.md SUPPORT.md GOVERNANCE.md TRADEMARK.md CHANGELOG.md
ls -R .github
node scripts/check-commits.mjs --require-signoff origin/main HEAD
grep -rnIE '\b(TODO|FIXME|XXX)\b' packages plugins ee apps cli
git ls-files | grep -iE '(^|/)(\.env($|\.)|data/|logs/|.*\.pem$|.*\.key$|.*\.p12|.*\.log$|id_rsa|.*\.sqlite|\.DS_Store)'
(cd cli && npm pack --dry-run --json)   # in a scratch clone, so the staged template is not left behind
```

| Item | Result |
|---|---|
| Root files | All present: `LICENSE`, `NOTICE`, `README.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `SUPPORT.md`, `GOVERNANCE.md`, `TRADEMARK.md`, `CHANGELOG.md`. Also `MAINTAINERS.md`, `ROADMAP.md`, `RELEASING.md`, `CITATION.cff`, `AGENTS.md`. |
| README quick start | Present: `npx agentpress-core new my-app`, `cd my-app`, `pnpm dev`, with Node and Docker needs stated. Not run here: the `npx` form needs the package on npm. The equivalent from a clone (D) works. |
| `.github/` | Issue templates `bug.yml`, `feature.yml`, `plugin-idea.yml` and `config.yml` (blank issues off, vulnerability link, docs link); `PULL_REQUEST_TEMPLATE.md`; `CODEOWNERS` (one line, `* @aton-of-data`); `dependabot.yml` (npm for `/`, `/packages/core`, `/cli`; docker; github-actions; weekly); `labels.yml`; workflows `ci.yml`, `codeql.yml`, `commits.yml`, `labels.yml`, `release.yml`, `scorecard.yml`. Nothing is missing. |
| Versions | `package.json` 1.2.0 (`agentpress-dsh`, private). `cli/package.json` 1.2.0 (`agentpress-core`). `CHANGELOG.md` was not read for this item. |
| `cli/package.json` fields | `repository` (git URL, `directory: cli`), `homepage`, `bugs` and `license: "Apache-2.0"` are all set and point at `github.com/aton-of-data/agentpress-core`. |
| `license` field accuracy | Not accurate. `npm pack --dry-run` lists 258 files, including `template/ee/LICENSE`, `template/ee/README.md`, `template/ee/sso_oidc/index.js` and `template/ee/sso_oidc/oidc.js`. Those are under the Enterprise draft licence, but the package says only `Apache-2.0`. The tarball root has `LICENSE` (Apache-2.0) and `README.md`; it does not have `NOTICE`. A human decision is needed (below). `package.json` was not changed. |
| Commit check | `node scripts/check-commits.mjs --require-signoff origin/main HEAD`: "13 commit(s) checked, all fine", exit 0. |
| TODO, FIXME, XXX | None in `packages/`, `plugins/`, `ee/`, `apps/`, `cli/`. |
| Files that should not be public | None tracked except `.env.example` (no real values, see B). `data/`, `logs/` and `.env` are ignored. `.claude/worktrees/` is ignored through `.git/info/exclude`. |
| Other | `docs/README.md` still describes this file as "the audit of version 1.0.0". |

## Decisions for a human

Open, for a maintainer:

1. `cli/package.json` `license` and the published tarball (audit F). The package ships `ee/`. Options:
   an SPDX expression such as `Apache-2.0 AND LicenseRef-AgentPress-Enterprise`, which also needs the
   licence text in the package, or the `ee/` folder left out of the tarball. Also decide whether `NOTICE`
   and `ee/LICENSE` go in the package root: today only `LICENSE` does.
2. `ee/LICENSE` is a draft with `[LICENSOR NAME]` as the licensor. A lawyer must review it, and the
   name must be filled in, before the first release that contains `ee/` (audits A and F). The same goes
   for `TRADEMARK.md`, which is a draft.
3. A secret scanner run on the repository before the first public release (audit B). Neither `gitleaks`
   nor `trufflehog` is installed on this machine.
4. Optional fixture clean-up (audit C): the non-reserved test domains, `gmail.com`, `zefiro*`,
   `suaempresa.com.br`, `lojas-sol.com.br`, and the procurement-body number `76276849000154` in
   `test/scouts.test.mjs`.
5. `NOTICE` names only the `@huggingface/transformers` path to `sharp-libvips`; the harness path
   (`@deepseek-ai/dsh-attachment-local`) is the second one. Add it if wanted (audit A).
6. `docs/README.md` line 109 says "the audit of version 1.0.0": change it to say 1.2.0.
7. Set `NPM_TOKEN` and the `npm` environment, and allow GitHub Actions to write packages, before the
   first tag. The `docker` job pushes to `ghcr.io/<owner>/<repo>`. Not checked in this audit.

Changed by this audit: only this file.
