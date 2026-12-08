# 0002. Open-core editions with caps and offline Ed25519 keys

- Status: Superseded by 0011
- Date: 2026-12-07

## Context

A paid edition needs a way to tell what an installation may do. Self-hosted installations often run
without internet access, and a licence server would add an outage path to every chat.
The design is in [editions.md](../editions.md) and `packages/core/src/edition.js`.

## Decision

- Without a key an installation is Community: 3 projects and 10 agents (`COMMUNITY`). A key lifts
  the caps and can add features.
- A key is `apl1.<payload>.<signature>`. The signature is Ed25519 over the payload bytes. The
  platform checks it with one public key (`VENDOR_PUBLIC_KEY`). It never calls a licence server.
- `readLicense` never throws. A bad, expired or unknown key gives Community plus the reason.
- A key works for `GRACE_DAYS` (14) days after `exp`.
- A cap stops growth only: creating a project or raising the agent total returns 402. Editing and
  removing always work, and nothing is deleted or switched off when a key ends.
- Keys are issued by hand with `scripts/license.mjs`. The private key is never committed.

## Consequences

- Verification works offline and adds no runtime dependency (`node:crypto` only).
- Keys are not revoked before `exp`. Keys should be short-lived (one year).
- `VENDOR_PUBLIC_KEY` is `null` until the maintainers generate a key pair, so every release without
  it runs as Community.
- The caps are in Apache code. A fork can remove them. The caps are a clear line for honest users,
  not protection.
- Whoever holds the private key can issue keys for every installation. Guarding it is an operational
  duty of the maintainers.

## Alternatives

- **A licence server.** Rejected: it adds a failure path and a privacy cost, and fails on air-gapped
  installations.
- **Symmetric (HMAC) keys.** Rejected: the verifying secret would ship in the code, so anyone could
  sign keys.
- **Disable the product when a key ends.** Rejected: a late renewal must not stop production chats.
- **Hard technical copy protection.** Rejected: the code is Apache-2.0 and cannot be made tamper-proof.
