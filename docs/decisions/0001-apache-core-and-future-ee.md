# 0001. Apache-2.0 core, with a separate `ee/` folder later

- Status: Accepted
- Date: 2026-12-07

## Context

The project wants companies to adopt it without a legal review that stops them, and it wants a way
to fund its work ([open-source.md](../open-source.md#4-how-the-project-earns-money)). Code released
under a licence cannot be taken back. Splitting the community by relicensing later would cost more
than any revenue it brought.

## Decision

- `packages/core`, `plugins/`, `apps/`, `cli/`, `docs/` and everything in the repository today is
  Apache-2.0 ([LICENSE](../../LICENSE), [NOTICE](../../NOTICE)). It stays Apache-2.0.
- Paid-only features, when they exist (SSO, custom roles, audit export), go in an `ee/` folder under
  a source-available commercial licence. `ee/` is created with its first paid feature, not before.
- The core never imports `ee/`. A feature in `ee/` registers through the SDK like any plugin, so the
  rule in [architecture.md](../architecture.md) holds for it too.
- The name and logo are protected by [TRADEMARK.md](../../TRADEMARK.md), not by the licence.

## Consequences

- Anyone may fork, host and sell the Apache code. The business rests on what a fork does not get:
  keys, support and a hosted service, not on copy protection.
- A test in `test/architecture.test.mjs` should enforce "the core does not import `ee/`" when the
  folder appears. That test does not exist yet because the folder does not.
- Runtime dependencies must be compatible with Apache-2.0. Check with `pnpm licenses list --prod`
  before a release.

## Alternatives

- **A source-available licence for everything** (BSL, SSPL). Rejected: many companies and the OSI
  do not treat it as open source, and it would have blocked the adoption the project wants.
- **AGPL.** Rejected: legal teams often ban it, and it would not stop a hosted competitor from
  asking for a commercial licence anyway.
- **Everything free, funded by services only.** Possible, and services stay part of the plan. It
  leaves no product revenue for work on the core.
