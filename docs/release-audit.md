# Release audit

Date: 2026-12-07. Scope: the working tree of `agentpress-core` at version 1.0.0, including changes that
were not committed yet, and the six commits of the local history.

| Audit | Status |
|---|---|
| A. Licences of production dependencies | Pass, with one item to review |
| B. Secrets in git history and tracked files | Pass |
| C. Personal data in tracked files | Pass, with two items to review |
| D. Fresh-copy replicability | Pass |
| E. Broken relative links in Markdown | One broken link |

## A. Licences of production dependencies

Commands:

```bash
pnpm licenses list --prod --json
```

590 package versions, grouped by licence:

| Licence | Packages |
|---|---|
| MIT | 498 |
| Apache-2.0 | 54 |
| BSD-3-Clause | 16 |
| ISC | 11 |
| MPL-2.0 | 3 |
| BSD-2-Clause | 2 |
| LGPL-3.0-or-later | 1 |
| 0BSD, BlueOak-1.0.0, Python-2.0, Unlicense, (MIT OR CC0-1.0) | 1 each |
| GPL, AGPL, SSPL, UNLICENSED, unknown | 0 |

Items to review:

| Package | Licence | Notes |
|---|---|---|
| `@img/sharp-libvips-darwin-arm64@1.3.4` | LGPL-3.0-or-later | A prebuilt libvips binary, an optional platform package of `sharp`, which `@deepseek-ai/dsh-attachment-local` pulls in. It is dynamically linked and not modified here. Decide whether the LGPL notice must be repeated in `NOTICE` or in a distributed image. |
| `@deepseek-ai/libreoffice-kit*@0.2.3` (3 packages) | MPL-2.0 | File-level copyleft. No change to the files is made here. Keep the notice if the files are redistributed. |
| `argparse@2.0.1` | Python-2.0 | Permissive. Listed because the name is unusual. |

The list is for the platform this was run on (macOS arm64). On Linux, pnpm installs the matching
`@img/sharp-libvips-linux-*` packages, which have the same licence. The `@deepseek-ai/dsh` packages are
a pinned pre-release (`0.2.2-rc.5`); their own licence field was read as given by the registry metadata.

## B. Secrets in git history

Commands:

```bash
git rev-list --all | wc -l            # 6 commits
git log -p --all > history.txt        # 43537 lines
grep -nE 'sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_|xox[baprs]-[A-Za-z0-9-]{8,}|BEGIN [A-Z ]*PRIVATE KEY|AIza[0-9A-Za-z_-]{30,}' history.txt
grep -niE '(password|passwd|secret|api_?key|token)["'"'"']? *[:=] *["'"'"']?[A-Za-z0-9_/+.-]{8,}' history.txt
git ls-files -z | xargs -0 grep -nIE '<the same key patterns>'    # tracked files, working tree
git ls-files | grep -iE '(^|/)(data/|\.env($|\.)|.*\.pem$|.*\.key$|.*\.sqlite|.*\.db$|.*\.sql$|.*dump|.*\.p12|id_rsa)'
```

Hits for key patterns. All are placeholders used by tests of the redaction code:

| Where | Value | Verdict |
|---|---|---|
| `test/cli.test.mjs` | `sk-never-printed-123`, `sk-hidden-value-456`, `postgresql://u:topsecret@db.example:5432/app` | Placeholder. The test proves the CLI does not print them. |
| `test/core.test.mjs`, `test/evals.test.mjs`, `test/telemetry.test.mjs`, `packages/core/src/evals.js` | `sk-proj-AbC123xyz987TESTKEY0000...`, `AKIAIOSFODNN7EXAMPLE` (AWS documentation value), `ghp_0123456789abcdefghijABCDEFGHIJ0123` | Placeholder test input for `redact`. |
| `test/*.test.mjs` | `s3cret-for-test`, `LEGACY-SECRET`, `SECRET-TOKEN`, `sk-secret-value`, `sk-ds`, `ya29.tok` | Placeholder. |

Other findings:

- No private key block, no `github_pat_`, no `xox` token, no `AIza` key.
- `.env.example` is the only tracked file that matches the "should not be public" patterns. It holds
  `DEEPSEEK_API_KEY=` empty, host, port and a `DATABASE_URL` for the local compose database
  (`press:press@localhost`). No real value.
- No `data/`, `.pem`, `.key`, `.sqlite`, `.db`, `.sql` or dump file is tracked.
- Every commit has the same author and committer, a GitHub `users.noreply.github.com` address.

Limit: the history has six commits, one of which imports the whole platform. Pattern search finds known
formats only. Run a dedicated scanner on the public repository before the first push if one is
available, because this audit did not use one.

## C. Personal data in tracked files

Commands:

```bash
git ls-files -z | xargs -0 grep -nIoE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'   # then drop example.com/.test/.local/.example
git ls-files -z | xargs -0 grep -nIE '\b[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}\b|\b[0-9]{2}\.[0-9]{3}\.[0-9]{3}/[0-9]{4}-[0-9]{2}\b'
git ls-files -z | xargs -0 grep -nIE '\b[0-9]{11}\b|\b[0-9]{14}\b'
git ls-files -z -- ':!pnpm-lock.yaml' | xargs -0 grep -nIE '(\+55|\+1|\(\s?[0-9]{2}\s?\))[ -]?9?[0-9]{4}[ -]?[0-9]{4}|\+?[0-9]{2} ?\(?[0-9]{2}\)? ?9?[0-9]{4}-[0-9]{4}'
```

| Kind | Result | Verdict |
|---|---|---|
| E-mail on `example.com`, `.test`, `.local`, `.example` | Many | Allowed by AGENTS.md. |
| E-mail on other domains | About 130 in tests: `ex.com` (46), `acme.com` (36), `x.com`, `b.co`, `empresa.com`, `r.com`, `c.com`, `plug.com`, `parts.com`, `agency.com`, `nowhere.com` | Test fixtures, local names such as `ana@ex.com`. Not real people, but the domains are not reserved. Optional: move them to `example.com`. |
| E-mail with a mail provider or a real-looking company | `ana@gmail.com`, `sol@gmail.com` in `test/sdr.test.mjs` and `test/scouts.test.mjs`; `zefiro*` domains in `test/sdr.test.mjs`; `ceo@bb.com.br`, `a@banco.com.br` and the name `BANCO DO BRASIL SA` in `test/sdr.test.mjs`; `ana@suaempresa.com.br` in `plugins/meetings/index.js`; `ana@mail.lojas-sol.com.br` in `plugins/meetings/company.js` | Needs a human look. The test checks that a sender domain matches a company name, so the real bank name is a fixture. `zefiro` may be a real company name. The `gmail.com` addresses are generic. `suaempresa.com.br` and `lojas-sol.com.br` look like examples, but are not reserved domains. |
| CPF-shaped numbers | `123.456.789-09` in tests and `packages/core/src/evals.js` | Common sample number, used to test redaction. |
| CNPJ-shaped numbers | `12.345.678/0001-95`, `12.345.678/0001-90`, `00.000.000/0001-91`, `11222333000181` | Sample numbers, used to test validation. |
| Phone numbers | Tests: `(11) 99999-0001`, `11999999999`, `(11) 98888-7777`. Blueprint examples: `+55 19 99800-1200`, `(19) 3255-1200`, `+55 41 99650-4400`, `(41) 3022-4400`, `+55 11 97700-3030` in `blueprints/examples/` | Fictional clients with `.example` e-mail addresses. A real person could own these numbers. Consider the `0000` ranges or a clearly fictional pattern. |

No real name, personal address or document number was found. This is a pattern search, not a review of
every line of prose and blueprints.

## D. Fresh-copy replicability

The repository has no `origin` remote and the changes of this release are not committed. So the test
used a copy of the working tree, made without `node_modules` and `.git`, as a stand-in for a clone. A
plain `git clone` of the six commits was also made but not tested.

Commands (in a scratch directory outside the repository):

```bash
git clone -q /Users/kali_reis/Documents/Github/agentpress-core fresh
rsync -a --exclude node_modules --exclude .git /Users/kali_reis/Documents/Github/agentpress-core/ fresh-wt/
cd fresh-wt
pnpm install --frozen-lockfile
pnpm check
TEST_DATABASE_URL=postgresql://press:press@localhost:5432/press_test_fresh EMBED_PROVIDER=off node scripts/test.mjs
```

| Step | Result | Time |
|---|---|---|
| `pnpm install --frozen-lockfile` | exit 0 (the pnpm store was warm) | 4 s |
| `pnpm check` | exit 0 | 5 s |
| `scripts/test.mjs` | exit 0, 306 tests, 306 pass, 0 fail | 78 s |

The database `press_test_fresh` was dropped afterwards (`DROP DATABASE IF EXISTS press_test_fresh WITH
(FORCE)`, run with node and `pg`). Only `press_test` remains. Both scratch copies were deleted.

Limits: the install time depends on a warm store. The suite ran against Postgres with pgvector on
`localhost:5432` and `EMBED_PROVIDER=off`. Node and pnpm versions were those of this machine, not the
CI matrix.

## E. Broken relative links in Markdown

Commands: a short Node script (kept outside the repository) read every `*.md` file listed by
`git ls-files` plus untracked ones, removed code fences, and checked that each relative link target
exists.

51 files, 260 relative links, 1 broken:

| File | Link | Problem |
|---|---|---|
| `docs/evals.md` | `../evals/scouts.evals.yaml` | The file does not exist in `evals/`, and it was never in the history. Either add the suite or remove the link. |

Links to anchors (`#section`) and to `https://` addresses were not checked.

## Decisions for a human

Resolved in the same change:

1. `NOTICE` names the LGPL-3.0 `sharp-libvips` and MPL-2.0 `libreoffice-kit` packages (audit A).
2. Fixtures: the bank name is now a made-up one, the blueprint phone numbers use `90000-01xx` and
   `3000-01xx`. `zefiro`, `suaempresa.com.br` ("your company") and `lojas-sol.com.br` are kept as
   made-up examples.
3. The broken link to `evals/scouts.evals.yaml` and every other mention of that suite and of
   `evals/scouts.mjs` (neither exists) are removed from the docs (audit E).

Open, for a maintainer:

4. A secret scanner run on the repository before the first public push (audit B).
5. `TRADEMARK.md` is a draft: have a lawyer review it, and register the name if wanted.
6. Set `NPM_TOKEN` and the `npm` environment, and allow GitHub Actions to write packages, before the
   first tag. The `docker` job pushes to `ghcr.io/<owner>/<repo>`.
