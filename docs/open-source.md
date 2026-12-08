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
| `ee/` (paid plugins, today `sso_oidc`) | A source-available commercial licence, [ee/LICENSE](../ee/LICENSE) | Same model as Strapi and GitLab: the code is readable, using it in production needs a key. |
| Third-party plugins | Their author's choice | The directory requires an OSI licence for free listings. |

Rules:

- Code already released under Apache-2.0 stays Apache-2.0. A licence cannot be taken back, and
  trying would split the community.
- The Community caps are in Apache code. A fork may remove them. That is accepted: the business
  rests on what a fork does not get (section 4).
- `ee/` exists since 1.2.0, with its first paid plugin. The core must not import `ee/`: a plugin in
  `ee/` registers through the SDK like any other plugin, and `test/architecture.test.mjs` checks
  `ee/` with the same rules as `plugins/`. Custom roles and audit export need core data, so they are
  Apache code gated by the licence ([decisions/0009](decisions/0009-enterprise-features-in-ee-and-core.md)).
- Dependencies: `@deepseek-ai/dsh` and its packages are MIT, which is compatible. Before each release,
  run `pnpm licenses list --prod` and refuse GPL/AGPL runtime dependencies in the core.

AgentPress uses the same edition split as [Strapi's scoped licence](https://github.com/strapi/strapi/blob/main/LICENSE).
The production subscription and development permissions are comparable to
[GitLab's Enterprise licence](https://gitlab.com/gitlab-org/gitlab/-/blob/master/ee/LICENSE).
The AgentPress licence states which terms govern when the customer has a signed agreement,
preserves third-party notices and leaves mandatory local rights in force.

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

Two plans: **Community**, free, as today, and **Enterprise**, by agreement. There is no middle plan
([decisions/0008](decisions/0008-two-editions-community-and-enterprise.md)).

### What other open-source frameworks do

Checked in December 2026 on the projects' own pages and public write-ups. Prices change: read the
source before you quote one.

| Project | Free part | What is paid |
|---|---|---|
| NestJS | the framework, MIT | enterprise support and consulting by the core team's company, official courses, paid developer tools (Devtools), sponsorship |
| Strapi | Community, self-hosted, MIT, no caps on content | a Growth plan per seat, an Enterprise plan by quote (SSO, review workflows, audit logs, support with SLA), and Strapi Cloud hosting billed apart |
| Mattermost, n8n, Grafana, Metabase | a free self-hosted edition | an enterprise licence key for SSO/SAML, audit and compliance features, plus support |
| Large open-source CMS projects | the software, GPL, and the trademark held by a foundation | a company that hosts it, sells extensions and runs an enterprise hosting service |

What they share:

- The free part is complete and useful on its own. The paid line sits at what a company with many
  users needs and a single developer does not: SSO, roles, audit, support with an answer time.
- Enterprise prices are by quote, not on a public table, at least at the start.
- Support and services pay first. Licence features and hosting follow once there are customers.
- The name is protected (`TRADEMARK.md`) so that only the project sells "AgentPress Enterprise" or a
  hosted AgentPress.

### What AgentPress sells

| Source | What the customer gets | Status |
|---|---|---|
| Enterprise key | caps set by the key (usually none), SSO (OpenID Connect), custom roles, audit export | built: caps, keys and the four features (also `white_label`) ([editions.md](editions.md), [enterprise.md](enterprise.md)). The vendor keys are not published yet, so no key is accepted until they are. SAML is not built |
| Enterprise support agreement | answer time, private channel, fixes on older versions, upgrade help | a DRAFT template exists ([enterprise/support-agreement-template.md](enterprise/support-agreement-template.md)); a lawyer must review it. Nothing in the code |
| Services | setup, custom plugins, blueprints and evals for a client, training | needs nothing in the code |
| Cloud (hosted) | no servers to run, backups, upgrades | not built; reuses [deployment.md](deployment.md) (Vercel + Neon or Docker) |
| Plugin directory | premium plugins sold by third parties, with a commission | not built |
| Sponsorship | the sponsor's name in the README | needs a sponsor page on GitHub |

Order: support agreements and services first, sold with an Enterprise key signed by hand. The `ee/`
features (SSO first) are built, because they are the reason a company buys a key instead of a
contract. Hosting and the plugin directory come later.

Prices are negotiated with each customer: there is no public price list. The agreement for a key
says the price, the caps and the support terms.

## 5. Is the core complete and reproducible?

Checked on 2026-12-07 against this repository.

**Ready:** Apache-2.0 licence and NOTICE, README quick start, `pnpm dev` from a fresh clone, Docker
Postgres, CI on Node 22 and 24 with Postgres, CodeQL, Dependabot, release workflow to npm with an
approval step, governance, contributing guide, code of conduct, security policy, support page,
changelog, semver policy (`docs/stability.md`), multi-tenant isolation, roles and permissions,
plugin system with per-tenant enable/disable and egress permissions, blueprints, evals, i18n (pt, en,
es), offline mode.

**Added in 1.2.0:** two editions (Community and Enterprise), plugin fields `feature` and `signIn`,
Studio sign-in through a plugin (`packages/core/src/signin.js`), the `ee/` folder with the
`sso_oidc` plugin, custom roles and audit export, all gated by the licence key
([enterprise.md](enterprise.md)).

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
5. Run the vendor key ceremony and publish the public keys in the vendor keyring
   ([licence-keys.md](licence-keys.md)). Until then every installation runs as Community, which is a valid first
   release, but no Enterprise key can be sold or used. Keep each private key outside the repository,
   in a password manager or a secrets store, with a backup. If it is lost, no new key can be issued
   and every customer needs a new build and a new key.
6. Have a lawyer read `TRADEMARK.md` and
   [enterprise/support-agreement-template.md](enterprise/support-agreement-template.md). All three
   are drafts.
7. Tag the release and push the tag. Check that the versions in `package.json` and
   `cli/package.json` and the CHANGELOG.md section agree with the tag (section 6).

Prices of Enterprise and of services are negotiated with each customer. This repository sets none.

P1, for a complete self-hosted product:

8. A first-run wizard in the browser (create the admin, pick a provider, create the first project).
   Today it is environment variables or a token file.
9. `agentpress plugin install` from an npm package name or a URL, with a checksum. Install from a
   folder or a `.tgz` already exists ([cli.md](cli.md)), with a compatibility check on `requires`.
10. The plugin directory: a site listing reviewed plugins, built from a Git repository of manifests.
    Third-party plugins run in the same process today (`docs/security.md`), so the directory needs
    either a review of every version or process isolation first.
11. Opt-in update check: Studio shows when a newer version exists. No auto-update of code.
12. Outbound webhooks (project created, lead, handoff). The OpenAPI description of the admin API
    exists ([reference/openapi.yaml](reference/openapi.yaml)).
13. API tokens that expire and can be limited to one project.
14. A documentation site generated from `docs/`.

P2, paid and later. Built in 1.2.0: SSO with OpenID Connect, custom roles, audit export and the
`ee/` folder with its commercial licence ([enterprise.md](enterprise.md)). Still left:

15. SAML for SSO, SCIM provisioning, and an option to turn off password sign-in once SSO is on.
16. Themes as installable packages (today a theme is data in the blueprint).
17. Custom domain per project.
18. Opt-in anonymous usage counts, to know how many installations exist.
19. Server on Bun, once the DeepSeek Harness runs on it (`docs/bun.md` lists the blockers).

## 6. Launch order

1. The maintainer steps of the P0 list.
2. Tag the release (new features, no breaking change), publish npm and the Docker image.
3. Announce with the quick start, `docs/editions.md` and this page linked.
4. Take the first Enterprise customers by hand (keys issued by the maintainers, see [licence-keys.md](licence-keys.md)) before building
   billing.
5. Then the P1 list, the plugin directory first.
