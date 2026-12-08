# Bun (experimental)

AgentPress runs on Node. This page says what Bun can and cannot do with it today. Nothing here
was run on Bun: Bun is not installed on the machine where this was written. "Expected" means
read from the code, not observed.

## Target version

`BUN_MIN` in `scripts/runtime.mjs` is `1.2.0`. It is the version this project aims at, a floor
we chose. It is not a version the suite has been tested on. Under Bun, `scripts/dev.mjs` and
`agentpress doctor` check the Bun version instead of the Node version. On Node nothing changes:
`^22.19.0 || >=24.0.0` still applies.

## What is expected to work

- Install: `pnpm install` stays the way to install. The lockfile is pnpm's.
- Scripts that are plain ES modules: `scripts/test.mjs`, `scripts/dev.mjs` up to the harness
  start, `scripts/create.mjs`, `scripts/providers.mjs`.
- Tests that do not boot the harness. `bun test` maps `node:test`; `pnpm test:bun` runs
  `scripts/test.mjs` with the same database setup as on Node.
- Tooling: the `agentpress` CLI commands that read files and call Node-only subcommands.

Node-only subcommands (`node --check`, `node --test`) are never sent to the Bun binary. They go
through `nodeBin()`: `process.execPath` on Node, and on Bun the `PRESS_NODE_BIN` variable or
`node` from `PATH`. So a Node binary must still be installed next to Bun.

## What does not work, and why

Booting the server under Bun is expected to fail. The harness `@deepseek-ai/dsh` uses Node
internals that Bun does not have:

- `dsh-app-boot`: `node-addon-require-builtin` and `internal/modules/*` (Node internal modules).
- `dsh-session-query-sqlite`: `node:sqlite` (`DatabaseSync`).
- `dsh-ptc-runtime-node`: `vm.SourceTextModule`.
- `node-pty` and `koffi`: native addons built for Node.

These are limits of the upstream package. This repository cannot fix them. If a Bun release adds
them, or the harness drops them, the experiment may start to work.

## How to try it

```bash
bun --version                  # 1.2.0 or newer
pnpm install --frozen-lockfile
pnpm test:bun                  # tests under `bun test`; needs Postgres, as `pnpm test` does
pnpm dev:bun                   # starts the harness with Bun
```

`pnpm dev:bun` prints a warning that server mode is experimental. The same switch works from
Node: `PRESS_RUNTIME=bun pnpm dev` or `node scripts/dev.mjs --runtime=bun`. The harness entry
is read from `bin` in `node_modules/@deepseek-ai/dsh/package.json`. `PRESS_BUN_BIN` names the
Bun binary when the script itself runs on Node and `bun` is not on `PATH`. Without the switch,
`pnpm dev` starts the harness as before.

## CI

The `bun` job in `.github/workflows/ci.yml` has `continue-on-error: true`. It installs with pnpm,
runs `bun scripts/test.mjs`, then `bun node_modules/@deepseek-ai/dsh/lib/bin.js --profile press
--dump-config` as a boot smoke test. A red `bun` job is shown on the pull request but does not
block a merge. The `test`, `audit`, `package` and `docker` jobs are not changed.

First result on GitHub Actions (2026-12-08, Bun from `oven-sh/setup-bun`): 310 of 313 tests passed
under `bun test`. Two CLI tests hit Bun's default 5 second test timeout; `scripts/test.mjs` now passes
`--timeout 120000` to Bun. The third, `plugin install from a folder`, fails because the architecture
test of the generated project exits 1 when run from the Bun job. The cause is not confirmed yet.

## Performance

The time of a chat turn is model latency and Postgres. Bun does not change either. Any gain would
be in start-up, install and tooling, and this page does not claim a number. To measure on both
runtimes, start the server on each and run the same benchmark against it:

```bash
pnpm bench          # node bench/run.mjs
bun bench/run.mjs   # same script, Bun
```

Server mode on Bun does not start today (see above), so the comparison needs a harness that does.
