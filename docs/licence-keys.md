# Licence keys: format, verification and threat model

This page describes how the platform checks an Enterprise licence key. For what a key does to an
installation, see [editions.md](editions.md). The decision is
[ADR 0011](decisions/0011-hybrid-post-quantum-licence-keys.md). The code is `readLicense` in
`packages/core/src/edition.js`. It is Apache-2.0 code that anyone can audit.

Keys are issued by the maintainers' private tooling. The private keys are encrypted at rest and never
leave the vendor's signing environment. This repository holds only the public keys and the verifier.

## Format

```
apl2.<payload>.<ed25519 signature>.<ml-dsa-65 signature>
```

All parts are base64url. The payload is JSON:

```json
{ "v": 2, "kid": "vk-2026a", "jti": "<22 characters, 128 random bits>", "aud": "agentpress-core",
  "edition": "enterprise", "sub": "Example Ltd", "projects": 25, "agents": 200, "features": [],
  "iat": "2026-12-08T10:00:00.000Z", "nbf": "2027-01-01T00:00:00.000Z", "exp": "2027-12-31T23:59:59.000Z" }
```

- Each part has exactly one valid spelling: base64url without padding, with no spare bits set. A key
  that decodes to the same bytes in another spelling is refused, so one licence is one string (spaces or
  a line break around the whole key from a paste are ignored). `exp`, `nbf` and `iat` are UTC stamps such as
  `2027-12-31T23:59:59.000Z`; a stamp without `Z` is refused, so no result depends on the host's time zone.
- Both signatures cover the bytes `agentpress-licence-v2`, a zero byte, then the exact payload bytes. The
  prefix keeps a signature from being reused in another protocol.
- Ed25519 signatures are 64 bytes and ML-DSA-65 signatures are 3309 bytes. A key is about 5 KB and the
  limit is 16 KB.
- `exp` is required and `nbf` is optional. After `exp` a key works for 14 more days (`GRACE_DAYS`).
- `aud` must be `agentpress-core`. `jti` is the licence id. `kid` names the key pair that signed.

## Verification rules

1. The prefix must be `apl2`. The old `apl1` format is refused.
2. `kid` is looked up in `VENDOR_KEYS` (`packages/core/src/edition.js`). It is read before the
   signatures only to choose the public keys; nothing else is trusted until they pass. An unknown `kid`
   is refused. The keyring holds `vk-2026a` (fingerprint in the code) from release 1.5.0 on; a build
   with an empty keyring, such as 1.4.0 and older, refuses every key.
3. A `kid` in `REVOKED_KIDS` or a `jti` in `REVOKED_LICENCES` is refused.
4. The Ed25519 signature must verify. The ML-DSA-65 signature must verify when the runtime supports it
   (Node 24.7 or newer). Both checks always run, so a broken second signature cannot hide a broken first.
5. On a runtime without ML-DSA-65 the key is accepted on Ed25519 alone (the signature must still have the
   right size). The edition then has `pq: false` and a `pqNote`, shown by `GET /press/api/meta`.
   `PRESS_LICENSE_REQUIRE_PQ=1` turns that case into a refusal. Any value other than empty, `0`,
   `false`, `no` or `off` counts as on, so a typo cannot switch the check off. The check runs on every read
   of the key (boot, Studio, CLI). A remote party cannot make a runtime that has ML-DSA-65 skip it.
6. `v` is 2, `aud` is right, the edition is `enterprise`, caps are whole numbers or `null`, `nbf` has
   passed, and `exp` plus the grace period has not. A licence for `community` is refused. At most 32
   extra `features` are read, each `[a-z0-9_]{1,40}`.

`readLicense` never throws. A bad key gives Community and the reason.

## Why hybrid

Ed25519 is small, fast and well tested, and runs on every Node. A large quantum computer would break it.
ML-DSA-65 (FIPS 204) resists that, but it is new and needs Node 24.7 or newer. Requiring both means a
forger must break both algorithms.

## Threat model

| Threat | What stops it | What does not |
|---|---|---|
| Forging a key | No valid signature without the private keys. | Nothing, if the private keys leak. |
| Theft of the private keys | Keys are encrypted at rest and stay in the vendor's signing environment. After a theft the `kid` is added to `REVOKED_KIDS` and a release goes out. | An installation that never updates keeps accepting old keys until `exp`. |
| A quantum computer forges Ed25519 | The ML-DSA-65 signature must also verify. | On a Node older than 24.7 only Ed25519 is checked, unless `PRESS_LICENSE_REQUIRE_PQ=1`. |
| A stolen or shared licence | `jti` identifies it and can be revoked. `exp` limits its life. | A key is a bearer token: it works wherever it is pasted until it is revoked. |
| A tampered build | Anyone can compare the code with this repository. | A fork or a patched build can drop the check. |

## What a fork can and cannot do

A fork can change `VENDOR_KEYS`, remove the check or change the caps. The code outside `ee/` is
Apache-2.0 and allows that. What protects the paid features is the licence of `ee/` and the customer
agreement, not the code. Obfuscation would add nothing in source-available code and would make audits
harder, so the verifier stays plain.
