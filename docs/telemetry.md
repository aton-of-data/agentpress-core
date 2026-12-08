# Telemetry: the daily check-in

Once a day an AgentPress installation tells the maintainers which version it runs, which edition,
and how many projects and agents it holds. It gets back the latest version number. That is all.
This page lists exactly what is sent. It is on by default and you can turn it off with one
variable.

## What is sent

One `POST` with JSON. These fields and no others (`buildPayload` in
[packages/core/src/checkin.js](../packages/core/src/checkin.js)). The example is an Enterprise
installation; on Community `keyId` and `licensee` are `null` and `features` is empty.

```json
{
  "v": 1,
  "instance": "3f6c2a9e-5b1d-4c7e-9a2f-8d0e1b7c4a65",
  "version": "1.2.0",
  "edition": "enterprise",
  "keyId": "cc71096a4704326e",
  "licensee": "Example Ltd",
  "features": [
    "sso",
    "custom_roles",
    "audit_export",
    "white_label"
  ],
  "ee": [
    "sso_oidc"
  ],
  "usage": {
    "projects": 4,
    "agents": 12
  },
  "limits": {
    "projects": null,
    "agents": 50
  },
  "atCap": false,
  "runtime": "node",
  "node": 22,
  "os": "darwin"
}
```

| Field | Meaning |
|---|---|
| `v` | Payload format, `1`. |
| `instance` | A random UUID made on first start and kept in the database. It is not derived from anything about the machine. |
| `version` | The platform version. |
| `edition` | `community` or `enterprise`. |
| `keyId` | `null` on Community. With a key: the first 16 hex characters of the SHA-256 of the key's signature part. Never the key. |
| `licensee` | `null` on Community. With a key: the name written in the key (`sub`), because it is business data covered by the agreement. |
| `features` | The features of the edition. |
| `ee` | Ids of the plugins loaded from `ee/`. |
| `usage` | How many projects and agents exist now. |
| `limits` | The edition's caps; `null` means no cap. |
| `atCap` | `true` when projects or agents are at or over a cap. |
| `runtime` | `vercel` when `VERCEL` is set, `docker` when `/.dockerenv` exists, else `node`. |
| `node` | The Node.js major version. |
| `os` | `process.platform`. |

## What is never sent

Chat content, prompts, project (tenant) names or slugs, user names or e-mails, host names, domains,
URLs, IP addresses (your own; see "On the receiving side"), model names, licence keys, settings or
secrets. A test seeds a project and a user and checks that their strings are not in the payload
([test/checkin.test.mjs](../test/checkin.test.mjs)).

## When and where

- Once at start, after the plugins load, and then at most once every 24 hours. The time of the
  last check-in is kept in the database (`checkin_last`), so a restart, or several replicas, do not
  send again within 24 hours. On serverless hosts without timers the daily cron tick
  (`/press/cron/tick`) sends it.
- To `https://agentpress.com.br/press/v1/checkin`, or to `PRESS_CHECKIN_URL` if you set it.
- It never blocks anything. The request has a 5 second timeout; any error is logged at debug level
  and ignored. A failed attempt is not retried until the next day.
- The first time, the log has one line saying what is sent and how to turn it off.

The server answers `{ latest, url, notice }`. The platform accepts a version number, an `https`
link and a short text, ignores anything else, and keeps the answer in the database. Studio shows
"Versão nova disponível" to administrators when `latest` is newer than the running version. The
`notice` is stored but not shown. Studio shows the state at Configuração da rede → Licença e
edição, and `GET /press/api/global/license` returns it as `checkin`.

## Why

- To tell you that a new version exists, including security fixes.
- To let the maintainers see how many installations exist, which versions and editions run, and how
  many sit at the Community caps. That decides where the project spends its time.

## Turn it off, or look first

| Setting | Effect |
|---|---|
| `PRESS_TELEMETRY=off` (also `0`, `false`) | Nothing is sent and nothing is stored. |
| `DO_NOT_TRACK=1` | The same. |
| `PRESS_TELEMETRY=print` | The exact payload is logged once and nothing is sent. |
| `PRESS_CHECKIN_URL=<url>` | Send it to your own endpoint instead. It must be `https`, with no `user:password`. `http` is accepted only for `localhost`, `127.0.0.1` and `[::1]`. An invalid value turns the check-in off and logs one warning. The check-in does not follow redirects. |

It is also off under `node --test`. Variables are in
[reference/configuration.md](reference/configuration.md). An installation without internet access
simply fails the request and goes on.

## Enterprise: the usage report

An Enterprise agreement may require a usage report. If the installation cannot reach the check-in
server, make the same data as a file and send it by e-mail:

```bash
agentpress license report > usage.json
```

or Studio → Configuração da rede → Licença e edição → "Baixar relatório de uso", or
`GET /press/api/global/license/report`. The file is the check-in payload plus `generatedAt`. See
[enterprise.md](enterprise.md#usage-report).

## On the receiving side

- Raw check-ins are kept for 90 days. The row of each installation (version, edition, counts, last
  seen) is kept for as long as the installation keeps checking in.
- The check-in tables have no IP column. The IP is used in memory for rate limiting. The
  receiving platform's request tracing, as for every request it receives, keeps a salted hash of the
  IP for 14 days by default.
- The `keyId` of an Enterprise check-in is recorded as a claim: check-ins are not signed, so the
  receiver cannot verify it.
- Nothing is sold or shared with a third party.

## Controller and legal basis

The controller is the AgentPress maintainers. Contact: open an issue in the repository. For a
security matter use the private route in [../SECURITY.md](../SECURITY.md). The legal basis is
legitimate interest (knowing which versions run and keeping the software safe and supported), with
an easy opt-out. The data above is technical; for `licensee` it is the business name in an
Enterprise agreement.

**Before the public launch a lawyer must review this page**, the retention periods and the legal
basis for each country where the software is offered.

## What this does not change

The licence check stays offline: a key is verified with a public key and the installation never asks
a server whether it may run ([decisions/0002](decisions/0002-open-core-editions-with-offline-keys.md)).
The decision for this check-in is [decisions/0010](decisions/0010-opt-out-checkin-and-enterprise-usage-report.md).
