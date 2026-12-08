# 0006. Plugins are trusted code in the same process

- Status: Accepted
- Date: 2026-12-07

## Context

Plugins add tools, channels, hooks and connectors. Running each in its own process or worker would
isolate them, and would add latency, a serialisation layer for the Cordis context that channel
plugins need, and operating cost. The project is young and its plugins are mostly first-party or
reviewed ([security.md](../security.md#plugins-are-trusted-code)).

## Decision

- A plugin runs in the same Node process as the core. Its `setup(ctx)` can receive the raw Cordis
  context, so it can read every client's data and use Node's `fetch`, `fs` and `child_process`.
- The SDK permissions (`network:<host>`, `storage`, `leads`, `handoff`, `prompt:modify`,
  `answer:modify`) are enforced for code that goes through the SDK context. They protect against
  mistakes, not against a hostile plugin.
- The boundary is kept by review and by `test/architecture.test.mjs`: a plugin imports only
  `sdk.js`, its own files and `node:` modules, reads only its own settings and storage, and reaches
  the network only through `ctx.fetch` or `pluginFetch`.
- The security policy states this limit: a plugin that does what the contract allows is out of scope
  for a vulnerability report ([SECURITY.md](../../SECURITY.md)). A plugin that escapes a guarantee
  `security.md` claims is in scope.

## Consequences

- Operators must review a plugin's source and pin its version before enabling it.
- A third-party marketplace needs process isolation first. The plugin directory in
  [open-source.md](../open-source.md) depends on either a review of every version or isolation.
- The plugin API stays simple: plain functions and a shared context.

## Alternatives

- **A worker or process per plugin.** Rejected for now: cost and complexity, and channel plugins
  need the raw Cordis context. It is the way to go before an open marketplace.
- **A VM or `vm` sandbox.** Rejected: `vm` is not a security boundary in Node.
- **Remote plugins over HTTP only.** Rejected: it would remove the channel and hook use cases.
