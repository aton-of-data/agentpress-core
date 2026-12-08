# Architecture decision records

An architecture decision record (ADR) is a short note that says what the project decided, why, and
what it gave up. It is written once. When a decision changes, a new ADR replaces the old one and the
old one stays, marked as superseded.

ADRs here record decisions that are already in the code. A proposal for a change that has not been
decided goes through the [RFC process](../../rfcs/README.md) first. If the code and an ADR disagree,
the code is right and the ADR needs a fix ([AGENTS.md](../../AGENTS.md)).

## Status values

| Status | Meaning |
|---|---|
| Proposed | written, not yet merged as accepted |
| Accepted | in force |
| Superseded by NNNN | replaced by a later ADR, kept for history |
| Deprecated | no longer applies, with no replacement |

## How to add one

1. Copy the template below to `NNNN-short-title.md`. `NNNN` is the next free number.
2. Fill every section. Keep it to one page. Link the code and docs it rests on.
3. Open a pull request. A maintainer approves it, as [GOVERNANCE.md](../../GOVERNANCE.md) says for
   decisions that change the contract or the boundaries.
4. Add it to the index below in the same pull request.

Never edit the decision of an accepted ADR. To change it, write a new ADR, set the old status to
`Superseded by NNNN`, and say why in the new one.

## Template

```markdown
# NNNN. Title

- Status: Proposed | Accepted | Superseded by NNNN | Deprecated
- Date: YYYY-MM-DD

## Context

The forces at play: what we needed, what constrained us.

## Decision

What we decided, in the active voice ("We use ...").

## Consequences

What becomes easier, what becomes harder, what we must now do or watch.

## Alternatives

What else we considered and why we did not choose it.
```

## Index

| ADR | Title | Status |
|---|---|---|
| [0001](0001-apache-core-and-future-ee.md) | Apache-2.0 core, with a separate `ee/` folder later | Accepted |
| [0002](0002-open-core-editions-with-offline-keys.md) | Open-core editions with caps and offline Ed25519 keys | Superseded by 0011 |
| [0003](0003-versioned-migrations-with-downgrade-guard.md) | Versioned migrations with a downgrade guard | Accepted |
| [0004](0004-dco-over-cla.md) | DCO sign-off instead of a CLA | Accepted |
| [0005](0005-node-server-bun-tooling.md) | Node for the server, Bun only for tooling | Accepted |
| [0006](0006-plugins-are-trusted-in-process-code.md) | Plugins are trusted code in the same process | Accepted |
| [0007](0007-postgres-pgvector-only-store.md) | Postgres with pgvector as the only store | Accepted |
| [0008](0008-two-editions-community-and-enterprise.md) | Two editions: Community and Enterprise | Accepted |
| [0009](0009-enterprise-features-in-ee-and-core.md) | Enterprise features: plugins in `ee/`, or gated core code | Accepted |
| [0010](0010-opt-out-checkin-and-enterprise-usage-report.md) | Opt-out check-in and an Enterprise usage report | Accepted |
| [0011](0011-hybrid-post-quantum-licence-keys.md) | Hybrid Ed25519 and ML-DSA-65 licence keys with a keyring | Accepted |
