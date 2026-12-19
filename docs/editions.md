# Editions and licence keys

An installation runs as one of two editions. The edition decides how many projects (clients) and
agents it may hold, and which paid features it unlocks.

| Edition | Projects | Agents (all projects together) | Features |
|---|---|---|---|
| Community (free, no key) | 3 | 10 | everything in this repository |
| Enterprise (key) | set in the key, usually no cap | set in the key, usually no cap | `sso`, `custom_roles`, `audit_export`, `white_label`, plus any in the key |

The page for buyers is [enterprise.md](enterprise.md). There is no edition between the two. A team that outgrows Community talks to the maintainers about
Enterprise; the key's caps and the agreement are sized for that team. Why two and not three:
[decisions/0008](decisions/0008-two-editions-community-and-enterprise.md).

## What Enterprise includes

| | Community | Enterprise |
|---|---|---|
| Code, plugins, Studio, chat, blueprints, evals | all | all, the same code |
| Projects and agents | 3 and 10 | set in the key |
| SSO (OpenID Connect), custom roles, audit export, white label | no | yes ([enterprise.md](enterprise.md)). SAML is not built |
| Support | GitHub issues, best effort | a support agreement: answer time, a private channel |
| Security fixes | latest minor of the current major | also older versions named in the agreement |
| Help to set up and upgrade | docs | included or paid by the hour, as the agreement says |

Items in the Enterprise column that are not code (support, answer times, older versions) exist only
in the signed agreement for a key. This page sets no price and no service level.

The Community caps are `COMMUNITY` in [packages/core/src/edition.js](../packages/core/src/edition.js).
They are a product decision, not a technical limit: change them there.

## What each feature switches

`hasFeature(edition, feature)` in `edition.js` answers whether the key lists a feature. Four
features are used today. Any other name in a key switches nothing.

| Feature | What it switches | Without it |
|---|---|---|
| `sso` | The `sso_oidc` plugin in `ee/`. A plugin that names a `feature` is on only when the key has it (`licensed()` in `packages/core/src/plugins.js`) | The plugin is off everywhere, even if a client or the network turned it on, and the sign-in button is not offered |
| `custom_roles` | Saving custom roles: `PUT /press/api/global/roles` | 402 `recurso da edição Enterprise (custom_roles)`. Reading and the roles already saved keep working |
| `audit_export` | `GET /press/api/global/audit/export` and `GET /press/api/tenants/:id/audit/export` | 402 `recurso da edição Enterprise (audit_export)` |
| `white_label` | Hiding the "Feito com AgentPress" link in the public chat with `theme.hide_branding: true` (see [blueprints.md](blueprints.md)) | The link shows, and the theme editor in Studio shows the option disabled |

The plugin catalog (`GET /press/api/global/plugins`) shows `feature`, `licensed` and `signIn` for every
plugin, so Studio can say why a plugin is off. Setup steps for each feature are in
[enterprise.md](enterprise.md). Why some are plugins and some are core code:
[decisions/0009](decisions/0009-enterprise-features-in-ee-and-core.md).

Every installation also sends a daily check-in (version, edition, counts) unless it is turned off:
[telemetry.md](telemetry.md). It grants nothing: the licence check stays offline.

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

A key is `apl2.<payload>.<ed25519 signature>.<ml-dsa-65 signature>`, every part base64url. The
payload is JSON:

```json
{ "v": 2, "kid": "vk-2026a", "jti": "<128-bit random id>", "aud": "agentpress-core",
  "edition": "enterprise", "sub": "Example Ltd", "projects": 25, "agents": 200,
  "features": [], "iat": "...", "nbf": "...", "exp": "2027-12-31T23:59:59.000Z" }
```

`projects` or `agents` set to `null` means no cap. `exp` is required; `nbf` is optional. Both
signatures cover the payload bytes with the prefix `agentpress-licence-v2` and a zero byte: Ed25519
and ML-DSA-65 (post-quantum). The platform looks up `kid` in the public keys of `VENDOR_KEYS` in
`packages/core/src/edition.js`, refuses a `kid` or `jti` listed in `REVOKED_KIDS` or
`REVOKED_LICENCES`, and needs the Ed25519 signature to verify. It also needs ML-DSA-65 to verify
when the Node runtime has it (Node 24.7 or newer). On an older Node it accepts the key on Ed25519
alone and sets `pq: false` in the edition, unless `PRESS_LICENSE_REQUIRE_PQ=1`. It works offline
and never calls a licence server. `VENDOR_KEYS` holds the vendor key pair `vk-2026a` from release
1.5.0 on; releases up to 1.4.0 have an empty keyring and refuse every key. The old `apl1` format is not accepted.
Details: [licence-keys.md](licence-keys.md).

A key keeps working for 14 days (`GRACE_DAYS`) after `exp`. After that the installation runs as
Community, and the reason is in the log and in `GET /press/api/global/license`.

### Installing a key

Either:

- set `PRESS_LICENSE_KEY` in the environment (wins over the saved one), or
- `PUT /press/api/global/license` with `{ "key": "apl2..." }` as a platform admin
  (`policy.global.edit`). The key is saved in `press_settings` and reaches every replica through the
  settings cache. An empty `key` removes it.

`GET /press/api/global/license` and `GET /press/api/meta` (field `edition`) show the edition, caps and
current usage. They never show the key.

### Issuing keys (maintainers)

Keys are issued by the maintainers' private tooling. This repository holds only the code that
verifies a key and the public keys in `VENDOR_KEYS`. The private keys are encrypted at rest and never
leave the vendor's signing environment. To revoke a key, a maintainer adds its `jti` or `kid` to
`REVOKED_LICENCES` or `REVOKED_KIDS` and releases. See [licence-keys.md](licence-keys.md). A fork that
wants its own keys replaces `VENDOR_KEYS` and signs with its own tools.

## Limits of this design

- The code outside `ee/` is Apache-2.0. Anyone may change `COMMUNITY` or remove a cap or a feature
  gate in a fork. They are a clear line for honest users, not copy protection. The code in `ee/` is
  under a commercial licence ([../ee/LICENSE](../ee/LICENSE)). See [open-source.md](open-source.md) for how
  the business does not depend on them.
- A revoked key stops working only in a release that lists it in `REVOKED_LICENCES` or `REVOKED_KIDS`; an installation that does not update keeps accepting it until `exp`. Issue short-lived keys (one year) for that reason.
- The caps count drafts. A project's published version is not counted separately.
- Studio has a "Licença e edição" screen for the edition, the usage and the key. It warns when the
  project cap is reached, and a 402 error there points to that screen. It has no screen for the
  agent cap beyond the 402 message.
