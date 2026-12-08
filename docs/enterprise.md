# AgentPress Enterprise

Enterprise is the paid edition of AgentPress. It runs the same code as Community. A signed licence
key lifts the project and agent caps and turns on four features: single sign-on, custom roles,
audit export and chat without the platform's branding (`white_label`). A support agreement comes with the key.

This page says what you get, how to set each feature up, and where the limits are. It sets no price
and no service level: those are in the agreement you sign. Keys and caps are described in
[editions.md](editions.md); the reason there are two editions and not three is
[decisions/0008](decisions/0008-two-editions-community-and-enterprise.md).

Em português: [pt-BR/enterprise.md](pt-BR/enterprise.md).

A step-by-step walk-through, with pictures, is [Tutorial 5: turn on Enterprise features](tutorials/05-enterprise.md).

## Community and Enterprise

| | Community | Enterprise |
|---|---|---|
| Price | free, no key | negotiated with each customer |
| Code, plugins, Studio, chat, blueprints, evals | all | all, the same code |
| Projects | 3 | set in the key, usually no cap |
| Agents (all projects together) | 10 | set in the key, usually no cap |
| SSO with OpenID Connect (`sso`) | no | yes |
| Custom roles (`custom_roles`) | no | yes |
| Audit export (`audit_export`) | no | yes |
| White label (`white_label`) | no | yes |
| Support | GitHub issues, best effort | a support agreement |
| Security fixes | latest minor of the current major | also older versions named in the agreement |
| Help to set up and upgrade | docs | as the agreement says |

## What a key switches on

| Feature | What it switches | Where the code is |
|---|---|---|
| `sso` | the `sso_oidc` plugin: it is off everywhere without this feature | `ee/sso_oidc/` |
| `custom_roles` | saving custom roles (`PUT /press/api/global/roles`) | core, gated by `hasFeature` |
| `audit_export` | the two audit export routes | core, gated by `hasFeature` |
| `white_label` | `theme.hide_branding` hides "Feito com AgentPress" in the public chat | core, gated by `hasFeature` |

Why some features are plugins and some are core code: [decisions/0009](decisions/0009-enterprise-features-in-ee-and-core.md).

Without the feature, a gated route answers **402** with `recurso da edição Enterprise (<feature>)`.
Nothing already saved is deleted or switched off when a key ends. The one exception is the SSO
plugin, which stops being offered on the sign-in page (see "Limits").

## Install a key

Either set `PRESS_LICENSE_KEY`, or save the key in Studio → Configuração da rede → Licença e edição.
The key format, the 14-day grace period and the HTTP route are in [editions.md](editions.md).

## Single sign-on (OpenID Connect)

People sign in to Studio with the account they already have at your identity provider. It works
with any OpenID Connect provider. The provider names below are the ones the plugin was written for:
Google Workspace, Microsoft Entra ID, Okta, Keycloak and Auth0.

What it does and does not do:

- It adds a button to the Studio sign-in page.
- Only people an administrator already added in Studio → Usuários can sign in. SSO proves who the
  person is. It does not create users and does not give roles.
- Password sign-in stays available. SSO does not turn it off.

### Before you start

1. A valid Enterprise key with the `sso` feature.
2. `PRESS_PUBLIC_URL` set to the HTTPS address people use to reach AgentPress, with no trailing
   path, for example `https://press.example.com`.
3. `PRESS_SECRET` set to a long random value, the same on every replica
   ([reference/configuration.md](reference/configuration.md)). A sign-in started on one replica
   cannot finish on another otherwise.
4. The people who will sign in already exist in Studio → Usuários, with the same e-mail the
   provider holds for them.

### Steps

1. At your provider, create an OpenID Connect application of the "web" or "confidential" kind that
   uses the authorization code flow. The plugin asks for the scopes `openid email profile`; allow them in the app.
2. Set the redirect URI to `<PRESS_PUBLIC_URL>/press/sso/callback`. It must match exactly. For the
   example above: `https://press.example.com/press/sso/callback`.
3. Copy the client ID and the client secret. Copy the issuer URL too: it is the address whose
   `/.well-known/openid-configuration` the provider publishes.
4. In Studio, open Configuração da rede → Plugins, find "SSO (OpenID Connect)" and fill the global
   settings:

   | Setting | Value |
   |---|---|
   | `issuer` | the https issuer URL from step 3 |
   | `client_id` | the client ID |
   | `client_secret` | the client secret (stored as a secret, never shown again) |
   | `label` | the text of the sign-in button. The default is `SSO da empresa` |
   | `allowed_domains` | optional, separated by commas, for example `example.com, example.org`. Empty accepts any domain |

5. Leave the plugin's state at *Available* (do not set it to *Blocked*). Open the sign-in page in a
   private window: the button appears when the plugin is licensed, not blocked, and `issuer`,
   `client_id` and `client_secret` are saved.
6. Sign in with the button. The first time, the provider asks the person to consent.

#### Provider notes

- **Microsoft Entra ID.** Entra sends no `email_verified` claim. The plugin accepts the optional
  claim `xms_edov: true` instead. In the app registration, open Token configuration and add the
  optional claims `email` and `xms_edov` to the ID token. The issuer must be the one of your
  tenant, `https://login.microsoftonline.com/<tenant-id>/v2.0`. The multi-tenant `common` issuer is
  not supported.
- **Other providers.** Use the issuer the provider publishes. It must match the `iss` claim of its
  ID tokens exactly. The e-mail must come with `email_verified: true`.

What the plugin checks on the ID token: the signature (RS256 or ES256, with the provider's JWKS),
the issuer, the audience, the expiry, the nonce, and that the provider marks the e-mail as
verified (`email_verified`, or `xms_edov` for Entra ID). If any check fails, nobody signs in and the page shows a message.

Audit events: `auth.login` with `method: sso` when it works, `auth.sso_refused` when the e-mail is
not a Studio user. Both are in Studio → Auditoria and in the audit export below.

How the flow is protected: [security.md](security.md) (the "Single sign-on" item). How a plugin declares a
sign-in method: [plugins.md](plugins.md#sign-in-methods-signin).

### When the button does not appear

| Check | Fix |
|---|---|
| Is the key valid and does it list `sso`? | `GET /press/api/global/license` shows `features` |
| Are the four settings saved? | `issuer`, `client_id` and `client_secret` are required |
| Is `PRESS_PUBLIC_URL` the address people use? | unset, it is `http://127.0.0.1:<port>`, so the provider is sent there. Set to an empty value, starting a sign-in answers 409 |
| Is the plugin blocked or denied by the network policy? | Configuração da rede → Plugins |

### When sign-in fails

- "este e-mail não tem acesso ao Studio": add the person in Studio → Usuários first.
- "Termine a entrada no mesmo navegador em que começou": the return came in another browser or
  another profile. Start again in the browser where you will finish.
- "A entrada demorou demais": the sign-in lasts 10 minutes. Start again.
- A redirect URI error at the provider: the address in step 2 differs from `PRESS_PUBLIC_URL`.

## Custom roles

The built-in roles stay as they are. Custom roles add roles of your own, built from the
permissions the platform already has (`PERMISSIONS` in
[packages/core/src/policy.js](../packages/core/src/policy.js)).

A role has:

| Field | Meaning |
|---|---|
| `id` | a short identifier, used when you give the role to a user |
| `label` | the name Studio shows |
| `scope` | `global` (across every project) or `tenant` (one project) |
| `grants` | a list of permissions, for example `tenant.read`, `inbox.read`, `audit.read` |

The list you save replaces the whole list of custom roles.

Steps in Studio: open the "Papéis" screen, add a role, pick its scope and its permissions, save.
Then give the role to a person in Studio → Usuários.

The same through the API, as a platform admin (`policy.global.edit`):

```bash
BASE=https://press.example.com/press/api
curl -s $BASE/global/roles -H "Authorization: Bearer $TOKEN"

curl -s -X PUT $BASE/global/roles -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"custom":[{"id":"support_lead","label":"Líder de suporte","scope":"tenant","grants":["tenant.read","inbox.read","inbox.reply","leads.read","audit.read"]}]}'
```

Rules:

- Saving needs the `custom_roles` feature and `users.global.manage`. Without the feature the answer
  is 402. The answer to a read has `editable`, which says whether saving is possible now.
- Reading (`GET /press/api/global/roles`) needs `users.global.manage`, or `users.tenant.manage` on a
  project the person belongs to. It returns the built-in roles, the custom roles and the permission
  list.
- A role can only hold permissions from the platform's list. `*` is for the platform admin only. A
  role with `tenant` scope may not hold permissions that a project role must never have, so a
  wildcard that covers one, such as `tenant.*`, is refused.
- Saving a list that removes a role, or changes its scope, while a user still holds it is refused
  with 409 and names the users. Move those users to another role first.
- The id of a custom role is accepted wherever a role is: `POST /press/api/global/users`
  (`globalRole`) takes a custom role of scope `global`, and `POST /press/api/tenants/:id/members`
  (`role`) takes one of scope `tenant`. `GET /press/v1/meta` lists the custom roles.
- Nobody can give a role that holds a permission they do not hold themselves. Both routes answer 403
  (`você não pode dar um papel com permissões que você não tem`) otherwise. A custom global role
  with `users.global.manage` cannot make anyone a platform admin, and a person with a custom project
  role that holds `users.tenant.manage` can only hand out roles within their own permissions.
- Custom roles that already exist keep working after a key ends. Only editing stops.
- Each save is audited as `roles.update`.

## Audit export

Studio → Auditoria shows the hash-chained log. The export gives you the same rows as a file, to keep
them outside the database or to feed another tool.

| Route | Needs | Rows |
|---|---|---|
| `GET /press/api/global/audit/export` | `audit.read` globally | the whole platform |
| `GET /press/api/tenants/:id/audit/export` | `audit.read` on that project | one project |

Query parameters:

| Parameter | Meaning |
|---|---|
| `format` | `csv` or `jsonl` (default `jsonl`) |
| `from`, `to` | an ISO date (`2027-01-31`) or time. A date alone for `to` includes that whole day |

Limits and behaviour:

- At most 100 000 rows per call. Narrow the range with `from` and `to` to get more, in pieces.
- The global export has the header `x-audit-chain`: `ok`, or `broken:seq N` at the first row where
  the hash chain fails. The per-project export has no such header.
- Rows come oldest first, with `seq`, `at`, `actor`, `tenant_id`, `action`, `detail`, `prev_hash`
  and `hash`.
- In CSV, a cell that starts with `=`, `+`, `-` or `@` is changed so a spreadsheet does not run it
  as a formula.
- Each export is itself audited as `audit.export`.
- Without the `audit_export` feature the answer is 402.

```bash
BASE=https://press.example.com/press/api

# The whole platform, one month, as CSV
curl -s "$BASE/global/audit/export?format=csv&from=2027-01-01&to=2027-02-01" \
  -H "Authorization: Bearer $TOKEN" -o audit-2027-01.csv

# The chain result of the global export: print the response headers
curl -s -D - -o /dev/null "$BASE/global/audit/export?format=jsonl&to=2027-01-01" \
  -H "Authorization: Bearer $TOKEN" | grep -i x-audit-chain

# One project, as JSON lines
curl -s "$BASE/tenants/$TENANT_ID/audit/export?format=jsonl" \
  -H "Authorization: Bearer $TOKEN" -o audit-project.jsonl
```

The chain has no key. It shows a row that was edited or deleted by hand, but someone who can write to
the database tables can rebuild it. Keep the exported files where that person cannot write
([security.md](security.md)).

## The screens

The pictures were taken on an installation with no key, so they show the Community state: custom
roles are read-only with a notice, the export answers that it needs the Enterprise edition, and the
SSO plugin carries the *Enterprise* tag and the note *requires the Enterprise edition*. With a key,
the same screens let you act: pictures of them with a demo key (a made-up licensee) are in
[Tutorial 5](tutorials/05-enterprise.md) and the [Studio guide](studio-guide.md), which walk through
each one.

| Screen | Where | Picture |
|---|---|---|
| Sign in | `/press/studio/`. With `sso` licensed and set up, a second button carries your label | ![Sign-in screen](images/studio/en/login.webp) |
| Licence and edition | Network configuration → Licence and edition: edition, caps, features, the key box | ![Licence and edition](images/studio/en/global-license.webp) |
| The SSO plugin | Network configuration → Plugins: the *Enterprise* tag and its settings | ![The SSO plugin card](images/studio/en/global-plugins-sso.webp) |
| Roles | Network configuration → Roles: built-in roles, and custom roles when licensed | ![Roles](images/studio/en/global-roles.webp) |
| Audit and export | Network configuration → Audit: **Export CSV** and **Export JSONL** | ![Audit export](images/studio/en/global-audit-export.webp) |
| A client's audit | A client → Audit: the same, for one client | ![Client audit](images/studio/en/tenant-audit.webp) |

Every screen of Studio is in [studio-guide.md](studio-guide.md).

## The support agreement

A key is sold with a support agreement. The agreement, not this page, sets the terms. A draft
template that a lawyer must review is in
[enterprise/support-agreement-template.md](enterprise/support-agreement-template.md).

What the agreement covers:

- **Channel.** A private channel to the maintainers, named in the agreement.
- **Severity levels** and the response time for each. The times are written in the agreement.
- **Versions covered.** The current minor and the older versions the agreement names, for security
  fixes.
- **Help to install, configure and upgrade**, included or paid by the hour, as the agreement says.
- **The licence key**, its caps, its features and its end date.

What it does not cover unless the agreement says so:

- Code you wrote, plugins by third parties, and changes you made to the core.
- Your identity provider, your network, your database and your model provider.
- Hosting. AgentPress has no hosted service today.
- Legal compliance (GDPR, LGPD and others). That duty stays with the operator.

## How to buy

1. Open a GitHub issue titled "enterprise". Write no private details: no names of people, no
   contracts, no keys. [SUPPORT.md](../SUPPORT.md) says the same.
2. A maintainer replies and moves the talk to a private channel.
3. You agree on the caps, the features, the term and the support terms, and sign the agreement.
4. A maintainer signs a key for you ([editions.md](editions.md#issuing-keys-maintainers)). You
   install it as above.

## Limits

- **No SAML yet.** SSO is OpenID Connect only. Providers that offer only SAML cannot be used today.
- **Entra ID needs a tenant-specific issuer.** The multi-tenant `common` issuer is not supported.
- **No automatic user creation.** An administrator adds each person first. There is no SCIM.
- **Password sign-in stays available.** There is no setting to turn it off for everyone.
- **A key is not revoked before its end date.** It works offline and never calls a licence server.
  Keys are short-lived for that reason.
- **When a key ends**, there is a 14-day grace period. After it the installation runs as Community:
  nothing is deleted, but it cannot grow past the Community caps, the SSO button disappears, and
  roles and exports can no longer be edited or made. Custom roles already saved keep working.
- **The gate is in Apache code.** A fork can remove the gate in the core. The code in `ee/` is under
  a commercial licence that a fork does not get: see [../ee/README.md](../ee/README.md) and
  [decisions/0009](decisions/0009-enterprise-features-in-ee-and-core.md).
- **Vendor keys are not published yet.** Until the maintainers publish their keys in a release (the
  vendor keyring, [licence-keys.md](licence-keys.md)), every key is refused and installations run as Community
  ([open-source.md](open-source.md)).

## Usage report

Every installation sends a daily check-in unless it is turned off ([telemetry.md](telemetry.md)). The
agreement may require a usage report as well. An installation that cannot reach the check-in server
(air-gapped) makes the report as a file and sends it by e-mail, as the agreement says:

```bash
agentpress license report > usage.json
```

Studio has the same file under Configuração da rede → Licença e edição → "Baixar relatório de uso"
(`GET /press/api/global/license/report`, needs `policy.global.edit`). It holds the check-in fields
(version, edition, key id, licensee, features, counts of projects and agents, caps) and `generatedAt`.
It holds no chats, names or e-mails. The licence itself is still checked offline.
