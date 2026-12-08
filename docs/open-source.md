# Open-source plan

How AgentPress Core is published, governed and paid for. The model has two parts. First, a free
core anyone can install, a plugin directory and a trademark the project controls. Second, the same
code runs as a paid edition when a licence key lifts the caps ([editions.md](editions.md)).

This page records decisions and the work left. It is not legal advice: have a lawyer read the licence
and trademark sections before the public launch.

## 1. Licences

| Part | Licence | Why |
|---|---|---|
| `packages/core`, `plugins/`, `apps/`, `cli/`, `docs/`, everything here today | Apache-2.0 (already) | Permits commercial use, includes a patent grant, and is accepted by companies' legal teams. |
| Future paid-only features (SSO, custom roles, audit export) | A source-available commercial licence, in an `ee/` folder | Same model as Strapi and GitLab: the code is readable, using it needs a key. |
| Third-party plugins | Their author's choice | The directory requires an OSI licence for free listings. |

Rules:

- Code already released under Apache-2.0 stays Apache-2.0. A licence cannot be taken back, and
  trying would split the community.
- The Community caps are in Apache code. A fork may remove them. That is accepted: the business
  rests on what a fork does not get (section 4).
- `ee/` is created with its first paid feature, not before. The core must not import `ee/`: a plugin
  in `ee/` registers through the SDK like any other plugin. `test/architecture.test.mjs` should
  enforce that when the folder exists.
- Dependencies: `@deepseek-ai/dsh` and its packages are MIT, which is compatible. Before each release,
  run `pnpm licenses list --prod` and refuse GPL/AGPL runtime dependencies in the core.

## 2. Contributions

- Keep inbound = outbound: contributions come in under Apache-2.0. Add the **DCO**
  (`Signed-off-by:` on each commit) to CONTRIBUTING.md and a check in `.github/workflows/commits.yml`.
- A CLA is needed only to relicense contributions (for example to move core code into `ee/`). The
  plan above does not need that, so start without one.

## 3. Name and trademark

- The name decides more than the licence. Before the public launch, search trademark registers
  (INPI in Brazil, USPTO, EUIPO) and GitHub/npm for "AgentPress". Check whether other projects already use
  that name. If it is taken, rename now; renaming after launch is far more costly.
- Write `TRADEMARK.md`: forks may use the code, but not the name or logo for a different product or
  a hosted service. Most open-source products with a paid edition protect their name this way.
- Register the domain, the GitHub organisation and the npm scope under the project, not a person.

## 4. How the project earns money

| Source | What the customer gets | Status |
|---|---|---|
| Pro key | more projects and agents, email support | caps and keys implemented (`docs/editions.md`) |
| Enterprise key | SSO, custom roles, audit export, support agreement | flags exist (`EDITIONS`), features not built |
| Cloud (hosted) | no servers to run, backups, upgrades | not built; reuses `docs/deployment.md` (Vercel + Neon or Docker) |
| Plugin directory | premium plugins sold by third parties, with a commission | not built |
| Services | setup, custom plugins, training | needs nothing in the code |

Prices are not set here. Decide them with the first paying customers.

## 5. Is the core complete and reproducible?

Checked on 2026-12-07 against this repository.

**Ready:** Apache-2.0 licence and NOTICE, README quick start, `pnpm dev` from a fresh clone, Docker
Postgres, CI on Node 22 and 24 with Postgres, CodeQL, Dependabot, release workflow to npm with an
approval step, governance, contributing guide, code of conduct, security policy, support page,
changelog, semver policy (`docs/stability.md`), multi-tenant isolation, roles and permissions,
plugin system with per-tenant enable/disable and egress permissions, blueprints, evals, i18n (pt, en,
es), offline mode.

**Added in 1.1.0:** editions and licence keys with caps, plugin `requires` (platform version
range), a production `Dockerfile`, an optional Bun path for the tooling (`docs/bun.md`), test fixtures
without real company names.

**Still missing, by priority:**

P0, before announcing. Done in the repository:

- Versioned database migrations with a downgrade guard (`packages/core/src/migrations.js`,
  [system.md](system.md)).
- Studio screen "Licença e edição": usage against caps, install or remove a key, a 402 message that
  points to it.
- The Docker image is built in CI and pushed to GHCR by `release.yml` on a tag; npm publishes the
  `cli/` package (the root package is private).
- DCO sign-off is required on pull requests (`commits.yml`, [CONTRIBUTING.md](../CONTRIBUTING.md)).
- `TRADEMARK.md` (draft), licence notes in `NOTICE`, release audit in
  [release-audit.md](release-audit.md).

Only a maintainer can do these, in this order:

1. Pick the name: search trademark registers (INPI, USPTO, EUIPO), GitHub and npm. Have a lawyer
   read `TRADEMARK.md`.
2. Create the GitHub organisation and repository, push `main`, and turn on: private vulnerability
   reporting, branch protection on `main` with the checks `test (22.19)`, `test (24)`, `audit`, `package`,
   `docker` and `commits` required (not `bun`, which is non-blocking), the `npm`
   environment with required reviewers, and "Read and write" package permissions for Actions.
3. Run a secret scanner over the history once (for example `gitleaks detect`).
4. Add `NPM_TOKEN` to the `npm` environment, or set up npm trusted publishing for `release.yml`.
5. Optional for launch: generate the vendor key pair and set `VENDOR_PUBLIC_KEY`
   ([editions.md](editions.md)). Without it every installation runs as Community, which is a valid
   first release.
6. Tag `v1.1.0` and push the tag. The versions in `package.json` and `cli/package.json` and the
   CHANGELOG.md section already say 1.1.0 (section 6).

P1, for a complete self-hosted product:

7. A first-run wizard in the browser (create the admin, pick a provider, create the first project).
   Today it is environment variables or a token file.
8. `agentpress plugin install` from an npm package name or a URL, with a checksum. Install from a
   folder or a `.tgz` already exists ([cli.md](cli.md)), with a compatibility check on `requires`.
9. The plugin directory: a site listing reviewed plugins, built from a Git repository of manifests.
    Third-party plugins run in the same process today (`docs/security.md`), so the directory needs
    either a review of every version or process isolation first.
10. Opt-in update check: Studio shows when a newer version exists. No auto-update of code.
11. Outbound webhooks (project created, lead, handoff). The OpenAPI description of the admin API
    exists ([reference/openapi.yaml](reference/openapi.yaml)).
12. API tokens that expire and can be limited to one project.
13. A documentation site generated from `docs/`.

P2, paid and later:

14. SSO (OIDC, then SAML), custom roles, audit export: the first `ee/` features.
15. Themes as installable packages (today a theme is data in the blueprint).
16. Custom domain per project.
17. Opt-in anonymous usage counts, to know how many installations exist.
18. Server on Bun, once the DeepSeek Harness runs on it (`docs/bun.md` lists the blockers).

## 6. Launch order

1. The maintainer steps of the P0 list.
2. Tag `v1.1.0` (new features, no breaking change), publish npm and the Docker image.
3. Announce with the quick start, `docs/editions.md` and this page linked.
4. Take the first Pro customers by hand (keys signed with `scripts/license.mjs`) before building
   billing.
5. Then the P1 list, the plugin directory first.
