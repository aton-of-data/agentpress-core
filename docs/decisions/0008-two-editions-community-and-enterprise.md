# 0008. Two editions: Community and Enterprise

- Status: Accepted
- Date: 2026-12-08

## Context

[0002](0002-open-core-editions-with-offline-keys.md) added caps and offline keys with three
editions: Community, Pro and Enterprise. Pro had no feature of its own, only larger caps. No key was
ever issued: `VENDOR_PUBLIC_KEY` is still `null`, so every installation runs as Community.

The project wants one free plan and one paid plan. Comparable open-source projects put the paid
line at what a company needs and one developer does not (SSO, roles, audit, support with an answer
time) and price it by quote ([open-source.md](../open-source.md#4-how-the-project-earns-money)).

## Decision

- `EDITIONS` in `packages/core/src/edition.js` has two entries: `community` and `enterprise`.
- A key whose edition is anything else, `pro` included, is refused and the installation runs as
  Community with the reason.
- An Enterprise key sets its own caps (`null` for none) and its features, as before.
- Support, answer times and services are in the agreement that comes with a key, not in the code.

## Consequences

- One paid plan to explain, sell and support. A small team that outgrows Community gets an
  Enterprise key with caps sized for it.
- Nothing breaks for users: no Pro key exists.
- If a middle plan is needed later, it is a new ADR and a new entry in `EDITIONS`.

## Alternatives

- **Keep Pro as larger caps with email support.** Rejected for now: a plan with no feature of its
  own is hard to explain, and the first customers will be sold by hand anyway.
- **Accept old `pro` keys as Enterprise.** Not needed: none was issued.
