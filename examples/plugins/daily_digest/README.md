# daily_digest

Once a day, for each client that turned it on, post a short summary to a webhook: how many turns
the agents ran in the last 24 hours, what they cost, and how many leads arrived.

| | |
|---|---|
| Tools | none. It is a job |
| Settings | `webhook_url` (https, JSON POST), `hour_utc` (0 to 23, default 8) |
| Permissions | `network:*` (the host is the client's choice), `storage` |
| Body posted | `{ client, since, turns, cost_usd, new_leads }` |

## What it demonstrates

- **A scheduled job.** `setup(ctx)` registers `press.registerJob('daily_digest', ...)`. The host
  calls it on its own timer. On serverless, where there is no timer, a request to
  `/press/cron/tick` with `Authorization: Bearer $CRON_SECRET` calls every job with a deadline. The
  plugin skips its own timer when that secret is set.
- **Once a day, safely.** It keeps the day it last posted in its own storage
  (`press.store.kvGet` and `kvSet` under its own id) and writes it only after the webhook answered
  2xx, so a failure is retried on the next pass and a success is never repeated.
- **Egress outside a tool call.** There is no `ctx.fetch` in a job. `pluginFetch(press, tenant, id)`
  applies the same check: declared permissions, the client's policy, no private addresses.
- **A pure core.** `buildDigest`, `due` and `tick` take the store and the fetch as arguments, so the
  tests run with no database.

## What it does not do

- It sends nothing to a person. Pointing the webhook at a chat or an e-mail service is yours.
- `network:*` is a wide permission and Studio shows it. If every client uses one host, replace it
  with `network:<host>` and a fixed URL.
- It reads `press.store`, which is internal: its methods can change in a MINOR release. Pin the
  platform version you tested.
- Times are UTC.

## Run the test

```bash
node --test examples/plugins/daily_digest/test.mjs
```

To use it, see [../README.md](../README.md#use-one), then set `webhook_url` for a client in
Studio → Plugins. More on jobs and findings: [docs/extending/scheduled-agent.md](../../../docs/extending/scheduled-agent.md).
