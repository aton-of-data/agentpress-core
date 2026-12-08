# Editions and licence keys

An installation runs as one edition. The edition decides how many projects (clients) and agents it
may hold, and which paid features it unlocks.

| Edition | Projects | Agents (all projects together) | Features |
|---|---|---|---|
| Community (no key) | 3 | 10 | everything in this repository |
| Pro (key) | set in the key | set in the key | set in the key |
| Enterprise (key) | set in the key | set in the key | `sso`, `custom_roles`, `audit_export` (reserved names), plus any in the key |

The Community caps are `COMMUNITY` in [packages/core/src/edition.js](../packages/core/src/edition.js).
They are a product decision, not a technical limit: change them there.

Today a key unlocks only the caps. `hasFeature` exists in `edition.js`, but no code calls it, so the
feature names do not switch anything on yet.

## What a cap does

- Creating a project (`POST /press/api/tenants`, `POST /press/api/tenants/import`, blueprint seeding)
  past the project cap returns **402** with the reason.
- Saving a draft (`PUT /press/api/tenants/:id/draft`) or importing a blueprint that would raise the
  total number of agents past the cap returns **402**.
- Editing or removing agents is always allowed. An installation that is over its caps (for example
  after a key ends) keeps running and serving chats; it only cannot grow.
- Nothing is deleted or switched off when a key ends.
- Seeding on boot logs the 402 and goes on, like any other seed error.

## Licence keys

A key is `apl1.<payload>.<signature>`. The payload is JSON:

```json
{ "v": 1, "edition": "pro", "sub": "Example Ltd", "projects": 25, "agents": 200,
  "features": [], "exp": "2027-12-31T23:59:59.000Z", "iat": "..." }
```

`projects` or `agents` set to `null` means no cap. The signature is Ed25519 over the payload bytes.
The platform checks it with the public key in `VENDOR_PUBLIC_KEY`. It works offline and never calls
a licence server.

A key keeps working for 14 days (`GRACE_DAYS`) after `exp`. After that the installation runs as
Community, and the reason is in the log and in `GET /press/api/global/license`.

### Installing a key

Either:

- set `PRESS_LICENSE_KEY` in the environment (wins over the saved one), or
- `PUT /press/api/global/license` with `{ "key": "apl1..." }` as a platform admin
  (`policy.global.edit`). The key is saved in `press_settings` and reaches every replica through the
  settings cache. An empty `key` removes it.

`GET /press/api/global/license` and `GET /press/api/meta` (field `edition`) show the edition, caps and
current usage. They never show the key.

### Issuing keys (maintainers)

```bash
node scripts/license.mjs keygen --out ~/.agentpress/license-private.pem
```

This prints the public key. Paste it into `VENDOR_PUBLIC_KEY` and release. Until that is done, this
build refuses every key and runs as Community.

```bash
node scripts/license.mjs sign --key ~/.agentpress/license-private.pem \
  --edition pro --sub "Example Ltd" --projects 25 --agents 200 --exp 2027-12-31
```

Never commit the private key. Whoever holds it can issue keys for every installation.

## Limits of this design

- The code is Apache-2.0. Anyone may change `COMMUNITY` or remove the check in a fork. The caps are
  a clear line for honest users, not copy protection. See [open-source.md](open-source.md) for how
  the business does not depend on them.
- Keys are not revoked before `exp`. Issue short-lived keys (one year) for that reason.
- The caps count drafts. A project's published version is not counted separately.
- Studio has a "Licença e edição" screen for the edition, the usage and the key. It warns when the
  project cap is reached, and a 402 error there points to that screen. It has no screen for the
  agent cap beyond the 402 message.
