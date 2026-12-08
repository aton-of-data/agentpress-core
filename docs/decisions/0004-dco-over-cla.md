# 0004. DCO sign-off instead of a CLA

- Status: Accepted
- Date: 2026-12-07

## Context

The project needs to know that a contribution may be submitted under Apache-2.0. A contributor
licence agreement (CLA) adds a legal step that discourages casual contributions, and it is needed
only to relicense contributions ([open-source.md](../open-source.md#2-contributions)).

## Decision

- Contributions come in under Apache-2.0 on the same terms they go out ("inbound = outbound").
- Every commit of a pull request carries a `Signed-off-by:` line, the
  [Developer Certificate of Origin](https://developercertificate.org). `git commit -s` adds it.
- The `commits` workflow runs `scripts/check-commits.mjs --require-signoff` and fails a pull request
  without sign-off. How to sign: [CONTRIBUTING.md](../../CONTRIBUTING.md#sign-off).
- Contributors keep their copyright. There is no CLA.

## Consequences

- The project cannot relicense contributed code without asking each author. That is why paid
  features go in a separate `ee/` folder written for that purpose ([0001](0001-apache-core-and-future-ee.md))
  and not by moving contributed core code.
- A sign-off is a statement, not a cryptographic signature. `git commit -S` is independent.
- Contributors must remember `-s`. The check and the contributing guide say how to fix a branch.

## Alternatives

- **A CLA.** Rejected: friction for contributors, and the plan does not need relicensing.
- **No provenance statement.** Rejected: the project could not show that a contribution was
  offered under the licence.
