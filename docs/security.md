# Security model

What AgentPress guarantees, what it does not, and what the operator must provide.

## Trust boundaries

| Actor | Trusted with | Not trusted with |
|---|---|---|
| Anonymous visitor | their own conversation (by a 128-bit visitor id) | anything else; rate-limited |
| Model output | nothing | tool selection is filtered, tool identity comes from the roster |
| Client roles (owner, editor, attendant, viewer) | their client, per role | other clients, global settings, accounts that exist outside their client |
| Global roles (agency manager, auditor) | every client, per role | the global policy, plugin allow-list, other global accounts |
| Platform admin | everything | — |
| **Plugin code** | **everything in the process** | see below |

## Plugins are trusted code

A plugin runs in the same Node process as the core. Its `setup(ctx)` receives the raw
Cordis context, including `ctx.press.store`, so it can read every client's data and use
Node's `fetch`, `fs` and `child_process` directly. The SDK permissions (`network:<host>`,
`storage`, `leads`, `handoff`, `prompt:modify`, `answer:modify`) are enforced for code
that goes through the SDK context (`ctx.fetch`, `ctx.kv`, `ctx.press.*`, hooks), which
protects against mistakes, not against a hostile plugin.

Treat installing a plugin like installing any third-party code: review the source, pin
the version, and allow it globally only after review (Studio → Plugins). A third-party
marketplace needs process isolation (a worker or a separate service per plugin), which
the core does not provide today.

## Enforced by the core

- **Authentication.** Bearer tokens, stored as SHA-256 hashes, shown once. Reissuing a
  user's access rotates it: earlier tokens stop working. Failed attempts are rate-limited
  per IP.
- **Account boundary.** A client manager can add a membership for any e-mail, but can
  only issue a token for an account whose every access is inside clients they manage.
  The last platform admin cannot be deleted or demoted.
- **RBAC per section.** Draft saves check a permission per changed spec section; any
  section without its own grant (agents, persona, HTTP tools, new keys) needs
  `agents.edit`.
- **Spec validation.** Size and shape limits (`SPEC_LIMITS` in `blueprints.js`) on
  import and save. An HTTP tool's `{param}` placeholders may fill the path or query,
  never the host: the model fills them, so it must not choose the destination.
- **Policy validation.** Global and local policy saves are checked for unknown keys and
  types (`validateGlobalPolicy`, `validateLocalPolicy`), and blueprint imports go
  through the same local check. A client can only narrow the platform: models, budget,
  steps, private URLs, reasoning effort and the egress allowlist. An allowlist that
  shares no host with the global one falls back to the global one, never to "any host".
- **Step cap.** Past `maxStepsPerTurn` the guard refuses tools and leaves one step for
  the answer; a model that keeps going after that is cancelled.
- **Tenant isolation.** See [architecture.md](architecture.md#isolation-model).
  Deleting a client purges all of its rows, including leads and messages; the audit log
  keeps the record of the deletion.
- **Secrets.** Plugin settings live in the plugin tables, never in the client spec
  (`spec.plugins` is applied on import and dropped from the stored spec and the Studio
  view). Secret settings are masked in Studio and stripped from exported
  blueprints. A secret a client may set does not inherit a platform-level value, so a
  platform credential never reaches an HTTP tool whose URL a client chose.
- **Egress.** `ctx.fetch` requires a declared `network:` permission, applies the egress
  allowlist, refuses private and link-local addresses by name AND by DNS resolution,
  never follows redirects, and times out after 20 s.
- **PII redaction.** With the `pii_redact` plugin on, CPF, CNPJ and card numbers are
  removed before the message is stored, so neither the model nor history replay sees them.
- **Abuse limits.** Public chat: per-IP and per-visitor rate limits, per-client and
  global concurrency caps (`503` when full). Tunable in the `press-core` config.
- **Headers.** Studio: strict CSP, `frame-ancestors 'none'`, `X-Frame-Options: DENY`.
  Chat: CSP that allows embedding. All: `nosniff`, `Referrer-Policy`. The admin API sends
  no CORS headers; the public API allows any origin (it is embedded on client sites and
  carries no credentials).
- **Errors.** Unexpected errors return `{ error: "erro interno", ref }`; details go to the
  log under the same `ref`.
- **WhatsApp.** A client with an access token must have an app secret; every webhook is
  then HMAC-verified. The verify token has no default. Redelivered messages are
  deduplicated. Webhooks are rate-limited per client (120/min) and messages per sender
  (10/min), and WhatsApp turns count against the same concurrency cap as the web chat
  (`503` when full, so Meta redelivers). A sandbox client (no access token) accepts
  unsigned posts for testing; set an app secret before publishing its webhook URL.
- **Connections.** OAuth of plugins is one implementation (`connections.js`): signed state
  with a 10-minute life, PKCE, and a finish step that needs the same signed-in person who
  started it, so a forwarded link cannot attach someone else's account. Set `PRESS_SECRET`
  when there is more than one instance. Connected tokens are written only by that module.
- **Single sign-on.** `signin.js` in the core runs the flow; the plugin (`ee/sso_oidc`) only talks to
  the provider. Threats and what stops them:
  - *Someone else's link signs you in to their account (login CSRF).* The sign-in page keeps a random
    browser secret. The signed state holds only its hash. Finishing needs the same secret, so a
    link started in another browser fails with 403.
  - *A forged or replayed state.* The state is HMAC-signed with `PRESS_SECRET` and lives 10 minutes.
    Use the same `PRESS_SECRET` on every replica.
  - *A stolen code.* PKCE (S256): the code is useless without the verifier, which the core derives
    and never sends to the browser.
  - *A replayed ID token.* The nonce is bound to the state, and the plugin checks it, with the
    signature (RS256 or ES256 against the provider's keys), `iss`, `aud` and `exp`.
  - *An e-mail the provider never confirmed.* The plugin needs `email_verified: true` (Entra ID:
    `xms_edov`). Domains can be limited with `allowed_domains`.
  - *Anyone in the provider's directory becoming a Studio user.* Only people an administrator
    already added can sign in; otherwise the answer is 403 and `auth.sso_refused` is audited.
    Nobody is created and no role is given by the provider.
  - *Codes in logs.* The callback hands code and state to Studio in the URL fragment, with
    `Referrer-Policy: no-referrer` and `no-store`.
  - *Guessing.* Start and finish share the sign-in rate limit per address.

  Limits: password sign-in stays on, so SSO does not remove the password risk. The e-mail is the
  link between the provider and the Studio user: if the provider lets a person change their e-mail
  to someone else's without verifying it, that person can sign in as them. Use a provider that
  verifies e-mails.
- **Daily check-in.** The installation sends its version, edition and counts of projects and agents
  to the maintainers (never chats, names, e-mails, hosts or keys). The answer is validated (a version
  number, an `https` link, capped text) and failure is ignored. Turn it off with
  `PRESS_TELEMETRY=off` or `DO_NOT_TRACK=1`; see [telemetry.md](telemetry.md). An operator who
  restricts outbound traffic can block it with no loss of function.
- **Audit export and roles.** Exporting the audit log needs the `audit_export` feature and
  `audit.read`, and is itself audited. CSV cells that start with `=`, `+`, `-` or `@` are changed so
  a spreadsheet does not run them. Custom roles cannot hold `*`, and a project-scope role cannot
  hold platform-wide permissions. Nobody can assign a role with a permission they lack
  themselves (403), so a custom role cannot be used to climb to platform admin.
- **CNPJ lookup.** The number a lead wrote is sent to brasilapi.com.br (then minhareceita.org).
  Partners' names are dropped. The agent cannot use a number the lead did not write, nor write
  prices or discounts of its own.
- **Booking page.** `/press/agendar/<client>/<card>` is public: the random card id is the secret
  of the link, and the page opens only after the agent was allowed to invite that lead. Opening
  it books nothing (a POST does), one lead books one call, and it is limited to 30 hits a minute.
- **Resend.** The reply webhook accepts only posts signed by Svix (HMAC-SHA256, 5-minute
  window) and is rate-limited per client (120/min). A reply reaches a card only through the
  card's own random address, and the agent writes and books only for the lead's stored
  address, whoever replied.
- **Kill switch.** Creating the file at `killFile` (default `./KILL`) stops every turn
  and every tool call immediately, process-wide, without a restart.
- **Audit.** Every admin action is appended to a hash-chained log; Studio → Auditoria
  shows whether the chain is intact. The chain has no key: it reveals a row edited or
  deleted by hand, but someone who can write to the Postgres tables can rebuild it. Ship
  the log off the host if you need it to stand up against that.

## Operator responsibilities

1. **TLS.** Terminate HTTPS at a reverse proxy; bind the process to `127.0.0.1`.
2. **`PRESS_TRUST_PROXY=1` only behind that proxy**, or anyone can choose their own
   rate-limit bucket with `X-Forwarded-For`.
3. **Egress proxy.** The DNS check cannot stop DNS rebinding between check and connect.
   In a cloud VM, block the metadata address (169.254.169.254) at the firewall and route
   outbound traffic through an allowlisting proxy.
4. **Never set `PRESS_DEMO=1` in production.** It allows private URLs for the seeded
   blueprints.
5. **Keep `.env` minimal.** Only the variables in [`.env.example`](../.env.example) that you use.
   Every other key in the file is readable by every plugin.
6. **Set `PRESS_ADMIN_EMAIL` / `PRESS_ADMIN_PASSWORD`** (a long random password, stored in a
   password manager) and change it in Studio after the first sign-in. Without them, the first
   admin gets a token in `data/admin-token.txt`: **delete that file** after storing it safely.
   Sign-in is rate limited per address and per account (10/min), passwords are scrypt hashes,
   unknown accounts answer exactly like wrong passwords, and sign-in sessions expire.
   On top of that, an account with 20 failed sign-ins in 15 minutes is locked for the rest of
   that window, counted in the database so it holds across serverless instances
   (`PRESS_LOCKOUT_FAILS`). The Studio sign-in screen takes only e-mail + password; API tokens
   are for integrations and are issued from Usuários → "token de API".
   **New people get an invitation link** (Usuários → "link de convite", or inviting someone to a
   client). The link opens a page where they pick their own password; it works once, expires in
   72 h (`PRESS_INVITE_HOURS`), and a new link cancels the previous one. The token travels in the
   URL fragment, so it never reaches server or proxy logs. Send it over a private channel.
   No e-mail service is needed. The same link resets a forgotten password.
7. **Back up the Postgres database** (see [deployment.md](deployment.md#backups)) and protect the
   backups: they contain conversations and leads.
8. **Data protection (LGPD/GDPR).** Conversations, leads and contact names are personal
   data. Define a retention period and a process for access and deletion requests per
   client. Deleting a client deletes its data; per-person deletion is a SQL operation
   today (see deployment.md).

## Known gaps

- No per-plugin process isolation (above).
- Tokens do not expire; rotate them from Studio → Usuários.
- No per-person data export/erase endpoint.
- Single-process rate limits; behind several replicas, repeat them at the load balancer.
