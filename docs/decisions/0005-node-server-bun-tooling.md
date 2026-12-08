# 0005. Node for the server, Bun only for tooling

- Status: Accepted
- Date: 2026-12-07

## Context

Bun starts and installs quickly, and some contributors use it. The server runs on the DeepSeek
Harness (`@deepseek-ai/dsh`), which uses Node internals that Bun does not have: `node:sqlite`,
`vm.SourceTextModule`, internal module loading and native addons ([bun.md](../bun.md#what-does-not-work-and-why)).
Those are limits of an upstream package this repository cannot fix.

## Decision

- The server runs on Node (`^22.19.0 || >=24.0.0`). CI and the release run on Node.
- Bun is an optional runtime for tooling scripts (`pnpm dev:bun`, `pnpm test:bun`). It targets
  `BUN_MIN` 1.2.0 in `scripts/runtime.mjs`, a floor, not a tested version.
- Node-only subcommands (`node --check`, `node --test`) never go to the Bun binary: they use
  `nodeBin()`, so Node must stay installed.
- pnpm stays the package manager and its lockfile the only lockfile.
- The `bun` CI job has `continue-on-error: true`: a red job is shown and does not block a merge.
- The server moves to Bun only when the harness runs on it.

## Consequences

- Nothing in the supported path depends on Bun. A Bun regression cannot block a release.
- [bun.md](../bun.md) says plainly that the Bun path was not run where it was written. Claims about
  speed stay out of the docs until measured.
- Two runtimes mean the tooling scripts must stay plain ES modules.

## Alternatives

- **Bun for everything.** Rejected: the server does not start on it.
- **Node only, no Bun path.** Rejected: the cost is small and it keeps the door open for the day the
  harness supports Bun.
- **Fork or patch the harness for Bun.** Rejected: it is upstream's code and the version is pinned.
