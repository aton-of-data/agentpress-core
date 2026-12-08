# Releasing

How a maintainer cuts a release. The steps match
[.github/workflows/release.yml](.github/workflows/release.yml). Versions follow
[Semantic Versioning](https://semver.org/) as [docs/stability.md](docs/stability.md#versions) defines
it. Only a maintainer ([MAINTAINERS.md](MAINTAINERS.md)) releases.

## One-time setup

- A protected GitHub environment named `npm`, with required reviewers. The publish job waits for
  their approval.
- Either `NPM_TOKEN` (an automation token) as a secret of that environment, or npm trusted
  publishing set up for this repository and workflow. With trusted publishing, delete the
  `NODE_AUTH_TOKEN` line from the workflow.
- "Read and write" package permissions for Actions, so the image can be pushed to GHCR.
- Branch protection on `main` with these checks required: `test (22.19)`, `test (24)`, `audit`,
  `package`, `docker` (all from `ci.yml`) and `commits` (from `commits.yml`). The `bun` job has
  `continue-on-error`: do not require it.

## Before you tag

1. Start from an up-to-date `main` with a clean tree.
2. Run the checks and read the output:
   ```bash
   pnpm install --frozen-lockfile
   pnpm check && pnpm test
   node --test examples/plugins/*/test.mjs
   ```
3. Choose the version from what changed: PATCH for fixes, MINOR for new optional behaviour, MAJOR for
   a removed or changed stable item.
4. Set the same `version` in **both** `package.json` and `cli/package.json`. The release workflow
   refuses a tag that does not match both.
5. In [CHANGELOG.md](CHANGELOG.md), rename `## [Unreleased]` to `## [X.Y.Z]` and add a new empty
   `## [Unreleased]` above it. The workflow refuses a tag with no `## [X.Y.Z]` heading, and the text
   under that heading becomes the release notes. A breaking change has the **Breaking:** prefix and
   an **Upgrading** section ([docs/stability.md](docs/stability.md#how-a-breaking-change-is-announced)).
   Update the link lines at the bottom of the file: `[Unreleased]` compares `vX.Y.Z...HEAD`, and
   `[X.Y.Z]` points at the release.
6. If the release adds a database migration, say so in the notes. Older platforms refuse a newer
   schema ([ADR 0003](docs/decisions/0003-versioned-migrations-with-downgrade-guard.md)), so a
   rollback needs a database backup taken before the upgrade.
7. Run `pnpm licenses list --prod` and refuse a GPL or AGPL runtime dependency in the core.
8. Commit with a sign-off and a Conventional Commit title:
   ```bash
   git commit -s -am "chore(release): X.Y.Z"
   node scripts/check-commits.mjs origin/main HEAD
   ```
9. Before merging, confirm that every licence shipped in the npm tarball is ready for
   distribution. If the tarball contains `template/ee/`, its Enterprise licence must be
   finalized with the licensor named and the review required by that licence complete.
10. Merge it to `main` through a pull request. Never push to `main` directly.

## Publication status

Merging the release PR prepares the source. The tag starts the release workflow. After the
workflow finishes, confirm that the expected version is available from the npm registry, that
the intended dist-tag points to it, and that GitHub has the release and its assets. Record the
workflow link and any blocker on the release PR before handing the release off.

### 1.2.0

PR [#5](https://github.com/aton-of-data/agentpress-core/pull/5) merged the version and changelog
into `main`. The release was reported as ready before the publication handoff was complete.
As checked on 2026-12-08, the remote had no `v1.2.0` tag or release workflow run for the version,
and npm's `latest` was `1.1.0`. The npm environment is configured for version tags and requires
reviewer approval. A publishing credential is configured for the workflow.

The release is pending maintainer approval of the final [Enterprise licence](ee/LICENSE).
The npm tarball includes `template/ee/`, and the current licence is marked as a draft with
the licensor left blank. After that is resolved, tag the verified `main` commit, approve the
npm environment deployment and check the published package:

```bash
npm view agentpress-core@1.2.0 version
npm view agentpress-core dist-tags.latest
gh release view v1.2.0
```

## Tag

```bash
git switch main && git pull
git tag -s vX.Y.Z -m "vX.Y.Z"     # or -a if you do not sign tags
git push origin vX.Y.Z
```

The tag is `v` plus the version, for example `v1.1.0`. A tag with a suffix, such as `v1.2.0-rc.1`, is
a pre-release (below). Never move or reuse a tag that has been pushed.

## What the workflow does

| Job | What |
|---|---|
| `test` | Postgres with pgvector, `pnpm check`, `pnpm test`, the example plugin tests, then the tag-matches-version and changelog-section checks |
| `publish` | needs `test` and the approval of the `npm` environment. Packs `cli/` (its `prepack` stages the template), writes `SHA256SUMS`, publishes that tarball to npm with provenance, and keeps the tarball and sums as an artifact. The root package is private |
| `docker` | needs `test`. Builds `linux/amd64` and `linux/arm64`, pushes `ghcr.io/<owner>/<repo>:X.Y.Z` and, for a version with no `-` suffix, `latest`. Then writes an SPDX SBOM of the image |
| `sbom` | needs `test`. Writes an SPDX SBOM of the repository |
| `github-release` | needs `publish`, `docker` and `sbom`. Builds the notes from CHANGELOG.md and creates the GitHub release with `SHA256SUMS`, the npm tarball and both SBOMs attached. A tag with a `-` suffix is marked as a pre-release |

If one job fails, fix the cause and use "Re-run failed jobs". Do not delete and re-push the tag
once npm has published: npm never accepts the same version twice.

## Verify

Replace `X.Y.Z` and `<owner>/<repo>` (the repository's path on GitHub).

```bash
npm view agentpress-core version                     # X.Y.Z
npm view agentpress-core dist.integrity
docker pull ghcr.io/<owner>/<repo>:X.Y.Z
```

Provenance: the package page on npmjs.com shows a "Built and signed on GitHub Actions" badge, and
in a project that depends on it `npm audit signatures` checks the signatures and provenance.

Checksums: download `SHA256SUMS` and the tarball from the GitHub release, then:

```bash
sha256sum -c SHA256SUMS      # on macOS: shasum -a 256 -c SHA256SUMS
```

Finally, try the published package in an empty folder:

```bash
npx agentpress-core@X.Y.Z new my-app
```

## Patch and hotfix

A fix for the current release goes through a normal pull request to `main`, then a PATCH release
as above. The project supports the latest minor of the current major ([SECURITY.md](SECURITY.md)),
so a fix is not backported to older minors. For a security fix, use a private advisory and its
temporary private fork, release, then publish the advisory with the fixed version.

The workflow releases whatever the tag points to. If `main` holds changes you do not want in the
hotfix, ask the maintainers first: a release branch from the tag is an exception, not the routine.

## Pre-releases

Use a suffix: `X.Y.Z-rc.1`. Set it in both `package.json` files, and give the changelog a
`## [X.Y.Z-rc.1]` heading. The workflow publishes the image without `latest` and marks the GitHub
release as a pre-release. npm gets it under the `next` dist-tag, so `npm install agentpress-core`
does not pick a pre-release; testers install it with `npm install agentpress-core@next`.

## A bad release

npm does not let you remove a version people may depend on, and a version number cannot be reused.

1. Deprecate it so installers see a warning:
   ```bash
   npm deprecate agentpress-core@X.Y.Z "Broken: use X.Y.Z+1. See https://github.com/<owner>/<repo>/releases"
   ```
2. Release a fixed PATCH version.
3. Edit the GitHub release notes of the bad one to say what is wrong and which version fixes it.
4. If `latest` on GHCR points to the bad image, push the fixed version, which moves `latest`.
5. `npm unpublish` is for a leaked secret or a harmful package only, and npm limits when it is
   allowed. If a secret leaked, rotate it first. Report a vulnerability through
   [SECURITY.md](SECURITY.md).
6. Add the problem to the CHANGELOG of the fixing release.
