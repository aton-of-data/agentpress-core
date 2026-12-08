# 0009. Enterprise features: plugins in ee/, or gated core code

- Status: Accepted
- Date: 2026-12-08

## Context

[0001](0001-apache-core-and-future-ee.md) said paid-only features go in an `ee/` folder under a
commercial licence, and that the core never imports it. [0008](0008-two-editions-community-and-enterprise.md)
left two editions. The first three paid features are SSO, custom roles and audit export.

They are not the same kind of thing. SSO can sit entirely in a plugin if the SDK lets a plugin offer
a sign-in method. Custom roles and the audit export need data only the core holds: the permission
list, the role tables and the hash-chained audit log. A plugin may not read those, by the rules in
[AGENTS.md](../../AGENTS.md).

## Decision

- When the SDK has an extension point for the feature, the feature is a plugin in `ee/<id>/`, under
  [ee/LICENSE](../../ee/LICENSE). It sets `feature` in its definition. Without the feature in the
  licence key, the plugin is off everywhere (`licensed()` in `packages/core/src/plugins.js`).
  SSO is the first: the `signIn` field of the SDK, the core module `signin.js`, and `ee/sso_oidc`.
- When the feature needs core data, it is core code and stays Apache-2.0. The code checks
  `hasFeature` and answers 402 without it. Custom roles and the audit export are these.
- The core never imports `ee/` and never names an Enterprise plugin. `test/architecture.test.mjs`
  checks `ee/` with the same rules as `plugins/`.
- The core code that serves a plugin's extension point (`signin.js`, `feature`) is generic. It holds
  everything that keeps the flow safe, so the paid plugin only talks to the provider.
- All gated routes answer the same 402: `recurso da edição Enterprise (<feature>)`.

## Consequences

- The gated core code is Apache-2.0. A fork can remove the gate and use custom roles and the audit
  export for free. This is accepted, as it is for the caps ([0002](0002-open-core-editions-with-offline-keys.md)).
  Those two features are small, and the value of Enterprise rests on support and on the code in
  `ee/`.
- The code in `ee/` is what a fork does not get legally: using it in production needs a key or an
  agreement. A fork can still read and change it, as the licence allows.
- The SDK gains two fields, `feature` and `signIn`. They are optional and add no breaking change.
- Plugins in `ee/` have the same security rules as any plugin, and the same trust: they run in the
  same process ([0006](0006-plugins-are-trusted-in-process-code.md)).
- Existing custom roles keep working after a key ends. Only editing needs the feature, so a lapse
  never locks people out.
- Each new paid feature must pick a side of the line above, and say why in its pull request.

## Alternatives

- **Everything in `ee/`, including roles and audit export.** Rejected: it needs the core to import or
  expose its internals to `ee/`, which breaks the rule that the core does not know `ee/`.
- **Everything in the core, gated.** Rejected for SSO: the whole plugin would be Apache code, and a
  fork would get the paid part with no legal gap.
- **A separate private repository for paid code.** Rejected for now: it hides the code that
  customers want to read, and splits the tests and the release.
- **No gate, support only.** Possible. It leaves no feature for a company to buy a key for.
