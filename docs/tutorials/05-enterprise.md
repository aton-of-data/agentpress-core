# Tutorial 5: turn on Enterprise features

You will install a licence key, set up single sign-on (SSO) with an OpenID Connect provider, create a
custom role, export the audit log, and learn what happens when the key ends. Enterprise runs the same
code as Community. The key switches on the features.

Other languages: [Português](../pt-BR/tutorials/05-enterprise.md) · [Español](../es/tutorials/05-enterprise.md)

What was checked when this page was written: on a clean installation with no key, in offline mode,
the Community screens and every `curl` answer quoted below that says `Community`, `402` or `422`. On
another installation started with a demo key for a made-up licensee (Example Ltd), the pictures
under *With an Enterprise key*. That demo key is not one you can use. Until the maintainers publish
their keys in a release (the vendor keyring, [licence-keys.md](../licence-keys.md)), a release refuses every key and
runs as Community. What was not checked: the two identity providers, and a sign-in through one. The provider steps come from the plugin code and the providers'
own documentation, and their consoles change names from time to time. Where a screen of yours differs,
trust the provider's current documentation and keep the values this page gives. The pictures marked
*Enterprise key* show a licensed installation. The others show the Community state, as it is.

The reference for everything here is [enterprise.md](../enterprise.md). This page is the walk-through.

## What you will have at the end

- A key installed, and the licence screen showing the Enterprise edition and its features.
- A button on the Studio sign-in page that signs people in with your company account.
- A custom role that you gave to a person.
- A CSV file of the audit log.
- A clear idea of what stops working, and what keeps working, when the key ends.

## Before you start

- AgentPress running and reachable by the people who will sign in. Tutorial 1 gives a local one;
  for SSO you need a public HTTPS address ([Tutorial 4](04-deploy-docker.md), [deployment.md](../deployment.md)).
  Node `^22.19` or `>=24`, pnpm 12 and Postgres with pgvector, as in [Tutorial 1](01-first-run.md).
- An Enterprise key: a text that starts with `apl2.`. Prices are negotiated with each customer.
  To ask, open a GitHub issue titled "enterprise" with no private details, as
  [SUPPORT.md](../../SUPPORT.md) says. A maintainer replies and moves the talk to a private channel.
  [How to buy](../enterprise.md#how-to-buy) lists the steps.
- A Studio administrator (platform administrator). Every command below uses a token. Get one:

  ```bash
  BASE=http://127.0.0.1:8787
  TOKEN=$(curl -s -X POST $BASE/press/v1/auth/login -H 'content-type: application/json' \
    -d '{"email":"admin@example.com","password":"change-me-please-1"}' \
    | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')
  ```

  Use your address, e-mail and password. `echo ${#TOKEN}` prints a number above zero when it worked.
  Never paste a token or a key in an issue, a chat or a commit.
- For SSO only, two settings in the environment of the server (`.env`, or the compose file):
  `PRESS_PUBLIC_URL`, the HTTPS address people use, with no trailing path, for example
  `https://press.example.com`; and `PRESS_SECRET`, a long random value, the same on every replica.
  Make one with `node -pe 'require("crypto").randomBytes(32).toString("hex")'`. Restart after you set them.
  Unset, `PRESS_PUBLIC_URL` is `http://127.0.0.1:<port>`, which works only on your own computer, and
  `PRESS_SECRET` is random for each start, so a sign-in cannot survive a restart.
- For SSO only, the people who will sign in must already exist in Studio, under *Usuários* (Users),
  with the same e-mail the provider holds for them.

## 1. See the edition you have now

```bash
curl -s $BASE/press/api/global/license -H "Authorization: Bearer $TOKEN"
```

Without a key it prints, on one line:

```text
{"edition":"community","label":"Community","licensee":null,"expires":null,"grace":false,"problem":null,"features":[],"limits":{"projects":3,"agents":10},"usage":{"projects":3,"agents":9}}
```

`usage` is yours and will differ. In Studio, open *Network configuration → Licence and edition*
(*Configuração da rede → Licença e edição*):

![Licence and edition without a key](../images/studio/en/global-license.webp)

With an Enterprise key:

![Licence and edition with an Enterprise key](../images/studio/en/global-license-ee.webp)

The first card has the edition, the use of projects and agents against the caps, and each feature
as *included* or *not included*. The box for the key is below it. Other cards on this screen are not
part of this tutorial. In this picture the installation
has 3 of 3 projects, which is why the overview also shows a cap notice.

## 2. Install the key

Pick one way.

**In Studio.** Paste the whole key, starting with `apl2.`, into *Licence key* and click **Save key**
(*Salvar chave*). It takes effect at once and is saved in the database, so every replica sees it.

**In the environment.** Add the key to `.env`, or to the `environment` of the app service:

```text
PRESS_LICENSE_KEY=apl2.<the rest of your key>
```

Then restart the server. A key in `PRESS_LICENSE_KEY` wins over one saved in Studio. **Remove key**
(*Remover chave*) in Studio removes only the saved one.

The same through the API:

```bash
curl -s -X PUT $BASE/press/api/global/license -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d "{\"key\":\"$KEY\"}"
```

`KEY` is a shell variable that holds your key. The key is not echoed back by any answer.

## 3. Check it worked

```bash
curl -s $BASE/press/api/global/license -H "Authorization: Bearer $TOKEN"
```

You should see `"edition":"enterprise"`, your name as `licensee`, the end date as `expires`,
`"problem":null`, and `features` with the features of the key. In Studio the title of the first card
reads *Enterprise*, and each feature of your key shows *included*.

A key that is refused answers `422` with the reason in Portuguese, the source language of the
platform. On an installation built without a vendor key, or while the maintainers have not published theirs:

```text
{"error":"esta instalação não tem chave pública para verificar licenças"}
```

Other reasons: `assinatura da licença inválida` (the text was cut or changed: paste it again, whole),
and `licença vencida em <date>` (the key ended more than 14 days ago: ask for a new one). Nothing is
saved when the key is refused.

## 4. Set up single sign-on

SSO adds a button to the Studio sign-in page. The person signs in at your identity provider, comes
back, and Studio opens. Rules to know first:

- Only people already in *Users* can sign in. SSO proves who the person is. It does not create users and
  does not give roles. Someone whose e-mail is not in *Users* sees
  `este e-mail não tem acesso ao Studio; peça a um administrador para adicionar você`.
- Password sign-in stays available. SSO does not turn it off.
- The plugin accepts the ID token only when its signature (RS256 or ES256), issuer, audience, expiry
  and nonce are right and the provider marks the e-mail as verified.
- The button shows when the key has `sso`, the plugin is not blocked, and `issuer`, `client_id`
  and `client_secret` are saved. The state of the plugin can stay at *Available*.

You do two things: create an application at the provider, then paste its values in Studio. The
redirect URI is the same for every provider:

```text
<PRESS_PUBLIC_URL>/press/sso/callback
```

For `PRESS_PUBLIC_URL=https://press.example.com` that is `https://press.example.com/press/sso/callback`.
It must match exactly, with no trailing slash. The plugin asks for the scopes `openid email profile`.

### 4.1 Google Workspace

1. Open the Google Cloud console and choose or create a project for this.
2. Open *APIs & Services → OAuth consent screen* (called *Google Auth platform* in newer consoles).
   Choose the user type **Internal**, so only accounts of your Workspace can sign in. Fill the app name
   and your support e-mail. Make sure the scopes `openid`, `email` and `profile` are allowed.
3. Open *Credentials → Create credentials → OAuth client ID*. Choose the type **Web application**.
4. Under *Authorized redirect URIs* add `https://press.example.com/press/sso/callback`, with your address.
5. Create it. Copy the **Client ID** and the **Client secret**.
6. The issuer is `https://accounts.google.com`.

In Studio, open *Network configuration → Plugins*, find *SSO (OpenID Connect)* and open its
*Network configuration* section. It sits at the bottom of the list. Fill it:

![The SSO plugin card, with the Enterprise tag](../images/studio/en/global-plugins-sso.webp)

With an Enterprise key:

![The SSO plugin card with the settings saved (Enterprise key)](../images/studio/en/global-plugins-sso-ee.webp)

| Field | Value for Google |
|---|---|
| Emissor (issuer) | `https://accounts.google.com` |
| Client ID | the Client ID from step 5 |
| Client secret | the Client secret from step 5. It is stored as a secret and never shown again |
| Texto do botão | for example `Google Workspace`. The default is `SSO da empresa` |
| Domínios de e-mail permitidos | your domain, for example `example.com`. Empty accepts any domain the provider vouches for |

Click **Salvar** (Save). Google sends `email_verified`, so nothing more is needed on its side.

### 4.2 Microsoft Entra ID

1. Open the Microsoft Entra admin center, *Identity → Applications → App registrations → New registration*.
2. Name it. Under *Supported account types* choose **Accounts in this organizational directory only**
   (single tenant). Under *Redirect URI* choose the platform **Web** and enter
   `https://press.example.com/press/sso/callback`. Register.
3. On the *Overview* page copy **Application (client) ID** and **Directory (tenant) ID**.
4. Open *Certificates & secrets → New client secret*. Copy the secret **Value** at once: Entra shows
   it only once. Do not copy the *Secret ID*.
5. Open *Token configuration → Add optional claim*. Choose the token type **ID** and tick `email` and
   `xms_edov`. Save. If Entra asks to add a Microsoft Graph permission for `email`, accept.
   Entra sends no `email_verified` claim. The plugin accepts `xms_edov: true` in its place, so
   without this step every sign-in fails with `o e-mail não foi verificado pelo provedor`.
6. The issuer is specific to your tenant:

   ```text
   https://login.microsoftonline.com/<Directory (tenant) ID>/v2.0
   ```

   The multi-tenant issuers (`common`, `organizations`) are not supported: the `iss` in the token
   would not match the one in the settings.

In Studio, fill the same card as for Google:

| Field | Value for Entra |
|---|---|
| Emissor (issuer) | the tenant issuer from step 6 |
| Client ID | the Application (client) ID |
| Client secret | the secret Value from step 4 |
| Texto do botão | for example `Microsoft`. |
| Domínios de e-mail permitidos | your domain, optional |

Click **Salvar**.

### 4.3 Test it

1. Make sure the person exists in *Users* with the same e-mail the provider holds.
2. Open the Studio address in a private window. A second button under **Sign in** carries your text:

   ```bash
   curl -s $BASE/press/v1/auth/sso
   ```

   prints `{"methods":[{"id":"sso_oidc","label":"Google Workspace"}]}` with your label. Without the key
   or with settings missing it prints `{"methods":[]}`, and no button shows.
3. Click the button. The first time, the provider asks for consent. You come back to Studio, signed in.
   Finish in the same browser where you started: the start is tied to it.
4. In *Audit*, the row `auth.login` shows `"method":"sso"`. A refused person shows `auth.sso_refused`.

### 4.4 Another provider

Okta, Keycloak and Auth0 follow the same shape: create a web application with the authorization code
flow, set the redirect URI above, copy the client ID and secret, and use the issuer the provider
publishes. The issuer must equal the `iss` of its ID tokens, and `<issuer>/.well-known/openid-configuration`
must answer. The e-mail must come with `email_verified: true`.

### If sign-in fails

| What you see | Cause and fix |
|---|---|
| No button | Run the `curl` in 4.3. Empty: the key has no `sso`, the plugin is *Blocked*, or a setting is missing (`issuer` must start with `https://`). |
| `PRESS_PUBLIC_URL não está definido` (409) | `PRESS_PUBLIC_URL` is set to an empty value. Give it the HTTPS address, or remove the line, and restart. |
| The provider redirects to `http://127.0.0.1:8787/press/sso/callback` | `PRESS_PUBLIC_URL` is not set, so the default was used. Set it and restart. |
| An error page at the provider about the redirect URI | The address you registered differs from `<PRESS_PUBLIC_URL>/press/sso/callback`. Check scheme, host, port and slash. |
| `o emissor do provedor não confere com o configurado` | The `issuer` setting differs from the one in the provider's discovery document. Copy it from `<issuer>/.well-known/openid-configuration`. For Entra, use the tenant issuer with `/v2.0`. |
| `o e-mail não foi verificado pelo provedor` | The provider did not mark the e-mail as verified. For Entra, add the optional claims in step 5. |
| `o token não é para este aplicativo` | The `client_id` is not the one of the application that issued the token. |
| `o provedor de login recusou a entrada: ...` | The provider refused the code. The text after the colon is its reason, for example a wrong client secret. |
| `este e-mail não tem acesso ao Studio; peça a um administrador para adicionar você` | Add the person in *Users* first, with the same e-mail. |
| `Termine a entrada no mesmo navegador em que começou.` | The return arrived in another browser or profile. Start again where you will finish. |
| `A entrada demorou demais. Tente de novo.` | A sign-in lasts 10 minutes. Start again. |
| `Link de entrada inválido. Tente entrar de novo.` | Replicas have different `PRESS_SECRET` values, or the link was changed. Set the same value everywhere. |

## 5. Create a custom role

Built-in roles stay as they are. A custom role has an identifier (`[a-z]`, then letters, digits or `_`,
2 to 40 characters), a name, a scope and a list of permissions from the platform's list. Scope *Client*
(`tenant`) gives the role inside one client. Scope *Network* (`global`) gives it across all clients.

In Studio, open *Network configuration → Roles* (*Papéis*). The built-in roles and their permissions
are listed. Without the feature the screen is read-only, as here:

![The Roles screen without the Enterprise feature](../images/studio/en/global-roles.webp)

With an Enterprise key:

![The Roles screen with a custom role being edited (Enterprise key)](../images/studio/en/global-roles-ee.webp)

With the feature:

1. Click **Add role** (*Adicionar papel*).
2. Fill *Identificador* (for example `support_lead`), *Nome* (for example `Líder de suporte`) and
   *Onde vale* (*Client*).
3. Tick the permissions, for example `tenant.read`, `inbox.read`, `inbox.reply`, `leads.read` and
   `audit.read`.
4. Click **Save roles** (*Salvar papéis*). The toast says `Papéis salvos.`

The same through the API. The list you send replaces the whole list:

```bash
curl -s -X PUT $BASE/press/api/global/roles -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"custom":[{"id":"support_lead","label":"Líder de suporte","scope":"tenant","grants":["tenant.read","inbox.read","inbox.reply","leads.read","audit.read"]}]}'
```

Then give the role: for a `tenant` role, open the client, tab *People* (*Pessoas*), and pick it in the
role list when you invite someone; for a `global` role, use *Users* (*Usuários*), field *Papel global*.

Check it worked:

```bash
curl -s $BASE/press/api/global/roles -H "Authorization: Bearer $TOKEN" \
  | node -pe 'const r = JSON.parse(require("fs").readFileSync(0,"utf8")); JSON.stringify({ editable: r.editable, custom: r.custom.map(c => c.id) })'
```

Expected with the feature: `{"editable":true,"custom":["support_lead"]}`. On Community it prints
`{"editable":false,"custom":[]}`, and the `PUT` answers `402`:

```text
{"error":"recurso da edição Enterprise (custom_roles); instale uma chave em Configuração da rede → Licença e edição"}
```

What the platform refuses, with `400` or `403` or `409`: an id that is not valid or that a built-in role
holds (`id reservado por um papel da plataforma`); the permission `*`; a `tenant` role with a permission
that a client role must never hold, such as `tenant.delete` or `tenant.*`; removing a role that a person
still holds (the answer names them: move them first); and giving a role with permissions you do not
hold yourself. The messages are in Portuguese and name the field.

## 6. Export the audit log

Studio has two screens with the log: *Network configuration → Audit* for the whole platform, and the
tab *Audit* of each client. Each has **Export CSV** and **Export JSONL**.

![The audit screen with the export buttons, after a click without the feature](../images/studio/en/global-audit-export.webp)

With an Enterprise key:

![The audit log after a CSV export, with the audit.export entry (Enterprise key)](../images/studio/en/global-audit-ee.webp)

In the picture the installation has no key. The click shows a notice and downloads nothing. With the
feature, the browser saves `auditoria.csv` or `auditoria.jsonl`. The client's own tab:

![The audit tab of a client](../images/studio/en/tenant-audit.webp)

For a script, use the API with the token in a header, never in the address:

```bash
# The whole platform, one month, as CSV
curl -s "$BASE/press/api/global/audit/export?format=csv&from=2027-01-01&to=2027-02-01" \
  -H "Authorization: Bearer $TOKEN" -o audit-2027-01.csv

# One client, as JSON lines. TENANT_ID is the id from GET /press/api/tenants
curl -s "$BASE/press/api/tenants/$TENANT_ID/audit/export?format=jsonl" \
  -H "Authorization: Bearer $TOKEN" -o audit-client.jsonl

# Did the hash chain hold? Print the header of a global export
curl -s -D - -o /dev/null "$BASE/press/api/global/audit/export?format=jsonl" \
  -H "Authorization: Bearer $TOKEN" | grep -i x-audit-chain
```

Check it worked: `head -3 audit-2027-01.csv` prints the header
`seq,at,actor,tenant_id,action,detail,prev_hash,hash` and then rows, oldest first. The last command
prints `x-audit-chain: ok`, or `x-audit-chain: broken:seq N` at the first row where the chain fails.

On Community the answer is `402`, with the message of step 5 but naming `audit_export`:

```text
{"error":"recurso da edição Enterprise (audit_export); instale uma chave em Configuração da rede → Licença e edição"}
```

Limits: at most 100 000 rows per call, so narrow `from` and `to` to get more in pieces. `format` is `csv`
or `jsonl` (default `jsonl`); another value answers `400`. A date alone for `to` includes that whole
day. Every export is itself logged as `audit.export`. In CSV, a cell that starts with `=`, `+`, `-` or
`@` is changed so a spreadsheet does not run it. The chain has no key: it shows a row edited by hand,
but someone who can write to the database can rebuild it. Keep the files where that person cannot
write ([security.md](../security.md)).

## 7. When a key ends

A key has an end date (`expires` on the licence screen). Nothing calls a server: the platform checks
the date itself, and re-reads the key every minute.

- **From the end date, for 14 days** the key keeps working. The licence screen shows
  *em período de tolerância* (in the grace period) next to the date, and `"grace":true` in the API.
  Renew in this time.
- **After 14 days** the installation runs as Community. The reason is in `problem`, for example
  `licença vencida em 2027-12-31`, and in the log.
- **Nothing is deleted or switched off.** Clients, agents and conversations stay. If you are over the
  Community caps (3 projects, 10 agents), nothing is removed: you cannot add more until you are under.
- **SSO stops.** The button disappears from the sign-in page. Password sign-in still works, so make
  sure at least one administrator has a password before the key ends.
- **Custom roles already saved keep working.** You can no longer edit them (`PUT` answers 402).
- **Audit export stops** (402). The log itself is still written and still viewable in Studio.
- **A key is not revoked before its end date.** There is no licence server, so keys are short.

To renew, install the new key as in step 2. The features come back at once. No restart is needed
for a key saved in Studio. A key in `PRESS_LICENSE_KEY` needs a restart.

## If something goes wrong

| Symptom | Cause and fix |
|---|---|
| `esta instalação não tem chave pública para verificar licenças` | This build has no vendor keys (a fork, or a release before the maintainers publish theirs), so it refuses every key. A release that carries the vendor keyring accepts yours. |
| `assinatura da licença inválida` | The key text is wrong: paste it again, whole, with no spaces or line breaks added. |
| The licence screen still says Community after a key in `.env` | The server was not restarted, or `PRESS_LICENSE_KEY` is not in the environment of the process. In Docker, check `docker compose exec app printenv PRESS_LICENSE_KEY` prints something. |
| `402` with `recurso da edição Enterprise (...)` | The key lacks that feature, or no key is installed. Step 3 lists the features. |
| `403` with `sem permissão: users.global.manage` | The token belongs to someone without that permission. Use a platform administrator. |
| `401` with `token ausente ou inválido` | `TOKEN` is empty or expired. Run the login command again. |
| SSO problems | See the table in step 4. |

## What you learned

- A key does not change the code. It switches on `sso`, `custom_roles` and `audit_export`, and lifts the caps.
- SSO needs a public HTTPS address, the same `PRESS_SECRET` everywhere, and people already in *Users*.
- Google Workspace needs the issuer `https://accounts.google.com`. Entra needs its tenant issuer and the
  optional claims `email` and `xms_edov`.
- Roles and exports work from Studio and from the API. Without the feature they answer 402.
- A key that ends gives 14 days of grace, then Community. Nothing is deleted.

## Next steps

- [enterprise.md](../enterprise.md): the reference, the support agreement and the limits
- [editions.md](../editions.md): the key format and the caps
- [security.md](../security.md): how SSO is protected, and what the operator must provide
- [Studio, screen by screen](../studio-guide.md): every screen, with pictures
