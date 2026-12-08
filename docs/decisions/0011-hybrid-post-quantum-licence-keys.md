# 0011. Hybrid Ed25519 and ML-DSA-65 licence keys with a keyring

- Status: Accepted
- Date: 2026-12-08

## Context

[0002](0002-open-core-editions-with-offline-keys.md) chose offline Ed25519 keys in the format
`apl1`. No key was ever issued and its public key was a throwaway, so the format can change
without migration. Three weaknesses remained: one public key with no rotation, no way to revoke a
key before `exp`, and an Ed25519-only signature that a future quantum computer could forge. The
issuing tool also lived in this public repository.

## Decision

- A key is `apl2.<payload>.<ed25519 signature>.<ml-dsa-65 signature>`. Both signatures cover
  `agentpress-licence-v2\0` plus the payload bytes. The payload has `v`, `kid`, `jti` (128-bit
  random), `aud` (`agentpress-core`), `edition`, `sub`, `projects`, `agents`, `features`, `iat`,
  `exp` (required) and `nbf` (optional). The size cap is 16 KB.
- The platform holds a keyring, `VENDOR_KEYS`, with one entry per key pair (`kid`, both public
  keys). A rotation adds an entry. `REVOKED_KIDS` and `REVOKED_LICENCES` (by `jti`) refuse a key
  pair or one licence in the next release.
- Ed25519 must verify. ML-DSA-65 must verify when the runtime has it (Node 24.7+). On an older Node
  the key is accepted on Ed25519 alone and the edition says `pq: false`; `PRESS_LICENSE_REQUIRE_PQ=1`
  makes that a refusal (any value but empty, `0`, `false`, `no` or `off` counts as on). Both checks
  always run. Each base64url part has one canonical spelling, and dates are UTC stamps with a `Z`.
- Keys are issued by the maintainers' private tooling, outside this repository. The private keys are
  encrypted at rest and never leave the vendor's signing environment. This repository holds only the
  verifier and the public keys; the verification rules are in [licence-keys.md](../licence-keys.md).
- The check-in `keyId` is the first 16 hex of sha256 of `kid:jti`.
- `VENDOR_KEYS` ships empty until the maintainers add their public keys. With no entry every key is
  refused.

## Consequences

- A forger needs both private keys to make a key that passes on Node 24.7+. Breaking one algorithm is
  not enough. On an older Node only Ed25519 protects, and an operator can require both.
- A key is about 5 KB, because an ML-DSA-65 signature is 3309 bytes. It fits an environment
  variable and the Studio text box.
- Revocation needs a release, and an installation that does not update keeps the key until `exp`.
  Keys stay short-lived (one year).
- The verifying code is Apache-2.0 and a fork can remove it. The licence of `ee/` and the agreement
  protect the paid features, not the code.
- Losing the private keys means a new key pair and a release.

## Alternatives

- **Ed25519 only.** Rejected: small and fast, but a single quantum-vulnerable algorithm for keys that
  may live for years.
- **ML-DSA-65 only.** Rejected: it needs Node 24.7+, and a younger algorithm should not be the only
  protection.
- **SLH-DSA.** Rejected: hash-based and conservative, but its signatures are 7.8 KB or more, too big
  for an environment variable and a text box.
- **An online licence server.** Rejected for the reasons in 0002: a failure path, a privacy cost, and
  no help for air-gapped installations.
- **Obfuscating the verifier.** Rejected: the code is source-available, obfuscation would only hurt
  audits and would not stop a determined fork.
