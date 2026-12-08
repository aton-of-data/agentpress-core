# HTTP API guide

One server, two APIs. The machine-readable list of every route is [openapi.yaml](openapi.yaml);
this page explains how to use them. The examples were run against a local server started with
`pnpm offline` on port 8799 and a throwaway database. Replace the host and port with yours
(`PRESS_HOST`, `PRESS_PORT`; the default is `http://127.0.0.1:8787`).

| API | Prefix | Who calls it | Sign-in | Stability |
|---|---|---|---|---|
| Public | `/press/v1` | the chat page, a site, your code | none (a visitor id for chat) | `site`, `history` and `chat` are stable; see [../stability.md](../stability.md) |
| Admin | `/press/api` | Studio, your scripts | bearer token | internal: can change in any release |
| Server | `/press/health`, `/press/cron/tick`, `/press/oauth/callback`, `/press/sso/callback`, channel webhooks | load balancer, cron, providers | none, or a secret | not a client API |

`/press/v1/auth/*`, `/press/v1/meta` and `/press/v1/i18n/:locale` live under the public prefix because
they run before anyone is signed in. [../stability.md](../stability.md) does not list them as stable.
Build on the admin API for automation if you accept that it may change, and pin the platform version.

## Authentication

The admin API takes a bearer token on every request:

```
Authorization: Bearer <token>
```

There are three kinds of token. All are the same header.

| Token | How you get it | Lifetime |
|---|---|---|
| First-admin token | Written to `<PRESS_DATA_DIR>/admin-token.txt` on the first boot of an empty database, or set with `PRESS_ADMIN_TOKEN`. | Does not expire |
| Session token | `POST /press/v1/auth/login` with e-mail and password (below), or accepting an invitation. | `PRESS_SESSION_DAYS`, 14 by default; `POST /press/api/auth/logout` revokes it |
| API token for a user | Studio, Usuários, or `POST /press/api/global/users/{uid}/token`. | Does not expire; rotate it in Studio |

The token file is created only when the database has no users. If you set `PRESS_ADMIN_EMAIL` and
`PRESS_ADMIN_PASSWORD` on a new database, that account exists, no token file is written, and you sign
in with the password. The folder is created if it does not exist.

What a token may do depends on the user's global role and their role in each client. Each admin
route in [openapi.yaml](openapi.yaml) names the permission it needs in `x-permission`; a caller
without it gets `403`. A missing, wrong or expired token gets `401`. Never put a token in a URL.

The public API needs no token. A visitor's conversation is addressed by a visitor id you choose
(16 to 64 characters from `A-Z a-z 0-9 _ -`); keep it secret per visitor, it is their only credential.

## Requests and responses

- Bodies are JSON (`content-type: application/json`). A body larger than 2,000,000 bytes is `413`;
  knowledge upload and retrieval check allow 15,000,000. Invalid JSON is `400`.
- Answers are JSON with `cache-control: no-store`, except the chat and playground streams.
- `PUT` and `POST` replace or create; there is no `PATCH`.
- A client (tenant) is addressed by its id or its slug in `{id}`.
- Lists are returned whole. There is no pagination. A few lists take their own query parameters
  (for example `?collection=` on the knowledge list); they are in [openapi.yaml](openapi.yaml)
  where they are known.
- CORS: the public API allows any origin (`GET, POST, OPTIONS`). The admin API sends no CORS headers
  and is meant to be called from the same origin or from a script.

## Errors

Every error has the same shape:

```json
{ "error": "o rascunho mudou desde que você começou a editar ..." }
```

Match on the status code, not on the text. Messages are Portuguese unless the caller sends an
`x-press-locale` header (admin API) or the client's language is not Portuguese (public chat routes).
An unexpected server error answers `500` with `{ "error": "erro interno", "ref": "<id>" }`; the
reference is in the server log.

| Status | Meaning here |
|---|---|
| 400 | Bad input: invalid JSON, missing field, bad visitor id, unknown option |
| 401 | Token missing, invalid or expired; wrong e-mail or password |
| 402 | The edition does not allow it (for example more than 3 projects on Community) |
| 403 | The caller lacks the permission for this route |
| 404 | Unknown route, client, version or document; unpublished client on the public API |
| 409 | Conflict: the draft changed since `baseRevision`; nothing to release; a part is in review |
| 413 | Body too large |
| 422 | Well formed but not acceptable: invalid spec or rollout, bad licence key, review text too short |
| 429 | Rate limit. The `retry-after` header says how many seconds to wait |
| 503 | Too many turns in flight (`retry-after: 5`), or the database is unreachable |

The admin API authenticates before it matches the route, so an anonymous caller gets `401` for
every path, existing or not.

## Rate limits and concurrency

Limits are counted in memory, per process, in a one-minute window. Behind several replicas, repeat them
in the load balancer ([../deployment.md](../deployment.md)).

| What | Limit | Configure |
|---|---|---|
| Public chat, per client address | 20 per minute | `chatPerMinutePerIp` |
| Public chat, per visitor in one client | 10 per minute | `chatPerMinutePerVisitor` |
| Turns in flight, per client | 8 (more answers `503`) | `maxConcurrentTurnsPerTenant` |
| Turns in flight, whole process | 64 | `maxConcurrentTurns` |
| Login and invitation routes | 10 per minute per address, and 10 per minute per e-mail for login | fixed |
| Failed logins for one e-mail | 20 in 15 minutes, then `429` with `retry-after: 900` | `PRESS_LOCKOUT_FAILS` |
| Rejected tokens, per address | 30 per minute | fixed |
| Public read routes (`site`, `history`, `i18n`) | 120 per minute per address | fixed |

The address is the TCP peer, or the first `X-Forwarded-For` entry when `PRESS_TRUST_PROXY=1`. Set that
only behind a proxy you control. The host keys are in [configuration.md](configuration.md).

## Examples

Set these once. `TOKEN` is read from the file so it does not land in your shell history. Use `jq`
instead of `node -p` if you have it.

```bash
BASE=http://127.0.0.1:8787/press
TOKEN=$(cat data/admin-token.txt)
```

### Sign in

The first-admin token is enough for everything below. To get a session token, give the account a
password once (the first-admin token is allowed to), then sign in:

```bash
curl -s -X POST $BASE/api/me/password \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"password":"a-password-of-10-or-more-characters"}'
# {"ok":true}

curl -s -X POST $BASE/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"admin@agentpress.local","password":"a-password-of-10-or-more-characters"}'
# {"token":"...","user":{"id":"...","email":"admin@agentpress.local","name":"Administrador",
#  "globalRole":"platform_admin","memberships":{}},"expiresInDays":14}
```

The default administrator e-mail comes from `config/product.yaml`. A wrong password is
`401 {"error":"..."}`. Use the returned token like any other:

```bash
SESSION=$(curl -s -X POST $BASE/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"admin@agentpress.local","password":"a-password-of-10-or-more-characters"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
curl -s $BASE/api/me -H "authorization: Bearer $SESSION"      # who am I, what may I do
curl -s -X POST $BASE/api/auth/logout -H "authorization: Bearer $SESSION"   # {"ok":true}
```

### List clients

```bash
curl -s $BASE/api/tenants -H "authorization: Bearer $TOKEN"
```

```json
[{"id":"...","slug":"starter","name":"Starter","status":"active","publishedVersion":1,
  "rollout":{"stable":{"version":1,"percent":100}},"pendingReviews":0,"agents":1,
  "usage":{"runs":0,"cost_usd":0},"budget":20,"role":null,"theme":{"title":"Starter"}}]
```

The list holds only the clients the token's user can see. `usage` has more fields than shown.

### Create a client

```bash
curl -s -X POST $BASE/api/tenants -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"slug":"acme","name":"Acme"}'
```

The answer is the whole client: `id`, `slug`, `draft` (a starter spec with one agent),
`publishedVersion: 0`, `draftRevision`, `release`, `effectivePolicy`, `plugins`, `permissions` and more.
The same slug again is `409`. On Community, a fourth project is `402`:

```json
{"error":"a edição Community permite até 3 projetos; esta instalação já tem 3"}
```

Send `"spec": {...}` to start from your own spec, and `"ownerEmail"` to make someone the owner. To
create a client from a blueprint file, use `POST /press/api/tenants/import` ([../blueprints.md](../blueprints.md)).

### Save the draft

The draft is the spec being edited. Read `draftRevision` from the client and send it back as
`baseRevision`: if someone saved in between, you get `409` instead of overwriting their work.

```bash
REV=$(curl -s $BASE/api/tenants/acme -H "authorization: Bearer $TOKEN" \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).draftRevision')

curl -s -X PUT $BASE/api/tenants/acme/draft -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d "{
    \"baseRevision\": \"$REV\", \"note\": \"friendlier tone\",
    \"spec\": {
      \"name\": \"Acme\", \"language\": \"en\", \"persona\": \"Short, friendly answers.\",
      \"agents\": [{\"slug\":\"atendimento\",\"name\":\"Support\",\"description\":\"General questions\",
                    \"instructions\":\"Answer from the knowledge base.\",\"tools\":[\"knowledge_search\"]}],
      \"theme\": {\"title\":\"Acme\"}
    }}"
```

The answer is the client again, plus `changed`: the spec keys that changed (here `["persona","agents"]`).
Saving what is already there changes nothing. Other results:

| Status | When |
|---|---|
| 409 | `baseRevision` is not the current one, or a part is in review |
| 422 | the spec is invalid, for example `{"error":"slug de agente inválido: Bad Slug!"}` |
| 402 | the spec has more agents than the edition allows |
| 403 | the token may not edit that part of the spec |

The draft does not reach customers until you publish it.

### Publish

```bash
curl -s -X POST $BASE/api/tenants/acme/publish -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"note":"first release"}'
# {"version":2,"status":"approved","rollout":{"stable":{"version":2,"percent":100}}}
```

`publish` submits the draft to the stable track. `POST /press/api/tenants/{id}/releases` does the same
and also takes `track` (`stable`, `beta`, `alpha`), `percent` (1 to 100, for beta and alpha), `summary`
and `testing`. When the client requires review (`requireReleaseReview` in its policy) the answer
has `"status":"pending"`, `summary` and `testing` need 10 characters or more each (`422` otherwise),
and a person with `tenant.release.approve` calls `POST .../releases/{v}/review` with
`{"decision":"approve"}` or `{"decision":"reject","note":"..."}`. Publishing a draft equal to the stable
version is `409`. The server assigns version numbers: do not assume the first one is 1 (the run above got `2`). The release model is in [../architecture.md](../architecture.md).

### Chat

No token. `site` is the client slug (or its public key, `pk_...`); `visitor` is your visitor id. The
answer is a Server-Sent Events stream, so use `-N` to see it as it arrives.

```bash
curl -N -X POST $BASE/v1/chat -H 'content-type: application/json' \
  -d '{"site":"acme","visitor":"visitor-0123456789ab","text":"Hello"}'
```

```
event: agent
data: {"type":"agent","agent":"atendimento","name":"Support","model":"offline"}

event: tool
data: {"type":"tool","name":"knowledge_search"}

event: delta
data: {"type":"delta","text":"I did not find that in the documents. Can I pass you to the team?"}

event: done
data: {"type":"done","runId":"...","status":"completed","reply":"I did not find that ...","agent":"atendimento","route":"default","usage":{...}}
```

(This output is from `pnpm offline`, which answers from the knowledge base without a model.) The
event types and their fields are in [../stability.md](../stability.md#public-chat-api-pressv1); a
client ignores types it does not know. The stream ends after `done`. A comment line `: ping` is sent
every 15 seconds to keep proxies open.

```bash
curl -s "$BASE/v1/history?site=acme&visitor=visitor-0123456789ab"
# {"status":"bot","messages":[{"id":1,"role":"user","text":"Hello",...},{"id":2,"role":"assistant",...}]}

curl -s $BASE/v1/site/acme      # name, language, theme, agents, skills, status
```

Errors: `400` for an empty text or a visitor id that is not 16 to 64 allowed characters, `404` for an unknown
or unpublished client or a client with the web channel off, `429` over the limits above (`retry-after`
says when to retry), `503` when too many turns run at once. Text longer than 4000 characters is cut.
A visitor who closes the connection does not cancel the turn: the answer is stored and `history` shows it.

### Single sign-on

Public routes, served under `/press/v1` like the password sign-in. They exist for Studio's sign-in
page; an SSO plugin from `ee/` must be licensed and set up for them to answer
([../enterprise.md](../enterprise.md#single-sign-on-openid-connect)).

- `GET /press/v1/auth/sso` returns `{ "methods": [{ "id", "label" }] }`, one entry per sign-in
  method that is available now. The list is empty when there is none.
- `POST /press/v1/auth/sso/{pid}/start` with `{ "browser": "<random string>" }` returns
  `{ "url": "<provider address>" }`. `browser` is a random secret of 22 to 128 characters from
  `A-Z a-z 0-9 _ -` that the caller keeps and sends again at the end. `404` when the method is not
  available, `409` when `PRESS_PUBLIC_URL` is not set.
- The provider sends the person to `GET /press/sso/callback`, which redirects to Studio at
  `#/sso?code=...&state=...` (or `#/sso?error=...`). Values travel in the fragment, so they stay out
  of logs.
- `POST /press/v1/auth/sso/finish` with `{ "code", "state", "browser" }` returns
  `{ "token", "user", "expiresInDays" }`, the same as the password sign-in. `400` for a bad or old
  state, `403` when `browser` differs from the one used at the start or the e-mail is not a Studio
  user, `401` when the provider refuses.

Start and finish share the password sign-in rate limit per address. Audit events: `auth.login`
(detail `method: sso`) and `auth.sso_refused`.

### Custom roles

```bash
curl -s $BASE/api/global/roles -H "authorization: Bearer $TOKEN"
```

Returns `{ builtin: { global, tenant }, custom, permissions, editable }`. Needs `users.global.manage`,
or `users.tenant.manage` on a project the caller belongs to.

```bash
curl -s -X PUT $BASE/api/global/roles -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"custom":[{"id":"support_lead","label":"Líder de suporte","scope":"tenant","grants":["tenant.read","inbox.read"]}]}'
```

Needs `users.global.manage` and the `custom_roles` feature (`402` without it). `400` lists what is
wrong, `409` names users who hold a role the new list would remove. Giving a role (`POST /press/api/global/users`, `POST /press/api/tenants/{id}/members`) is `403` when the role holds a permission the caller lacks. Details:
[../enterprise.md](../enterprise.md#custom-roles).

### Audit export

```bash
curl -s "$BASE/api/global/audit/export?format=csv&from=2027-01-01&to=2027-02-01" \
  -H "authorization: Bearer $TOKEN" -o audit.csv
curl -s "$BASE/api/tenants/$TENANT_ID/audit/export?format=jsonl" -H "authorization: Bearer $TOKEN"
```

Needs `audit.read` (globally, or on that project) and the `audit_export` feature (`402` without it).
At most 100 000 rows. The global export has the header `x-audit-chain`. Details:
[../enterprise.md](../enterprise.md#audit-export).

### Licence

Read the edition, its limits and what is in use:

```bash
curl -s $BASE/api/global/license -H "authorization: Bearer $TOKEN"
```

```json
{"edition":"community","label":"Community","licensee":null,"expires":null,"grace":false,
 "problem":null,"features":[],"limits":{"projects":3,"agents":10},"usage":{"projects":2,"agents":2}}
```

The answer also has `checkin`: `{ enabled, mode, last, latest, url, updateAvailable }`, what the daily
check-in learned ([../telemetry.md](../telemetry.md)). It is read-only.

`GET /api/global/license/report` (needs `policy.global.edit`) downloads the usage report as JSON: the
check-in payload plus `generatedAt`. Air-gapped Enterprise installations send it by e-mail.

Save a key (needs the `policy.global.edit` permission). An empty `key` removes the saved one:

```bash
curl -s -X PUT $BASE/api/global/license -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"key":"<your licence key>"}'
```

A key that cannot be read is `422`, for example `{"error":"chave de licença em formato desconhecido"}`.
`PRESS_LICENSE_KEY` in the environment wins over a saved key. Editions are described in
[../editions.md](../editions.md).

## Other routes

- `GET /press/health`: `200` with `{ ok, ready, bootFailed, db, store, cacheSync, knowledge, killSwitch,
  llmMode, liveSessions, turnsInFlight }`, or `503` when the database is unreachable. No token.
- `GET /press/cron/tick`: runs the scheduled jobs once. It exists only when `CRON_SECRET` or
  `PRESS_CRON_SECRET` is set, and needs `Authorization: Bearer <that secret>`; otherwise `404`.
- Channel webhooks (`/press/channels/whatsapp/{slug}`, `/press/channels/resend`) and the booking page
  (`/press/agendar/...`) belong to plugins and check their own signatures. See [../plugins.md](../plugins.md).
- Studio is served at `/press/studio/` and the chat page at `/c/<slug>`.

## Keeping this page honest

`test/openapi.test.mjs` fails when a route in `packages/core/src/http.js` is missing from
`openapi.yaml`, or `openapi.yaml` lists one the code does not serve. `node scripts/openapi.mjs`
prints the routes it finds. The request and response shapes of the less used routes are generic in
`openapi.yaml`: read the handler in `packages/core/src/http.js` for the exact fields.
