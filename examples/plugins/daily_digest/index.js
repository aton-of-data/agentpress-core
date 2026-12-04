// Example plugin: once a day, post a short summary of each client to a webhook.
// It has no tools: it is a scheduled job. Not loaded from here. To use it, copy this folder
// to plugins/daily_digest/ and change the SDK import below to '../../packages/core/src/sdk.js'.
import { clamp, definePressPlugin, pluginFetch, utcStamp } from '../../../packages/core/src/sdk.js'

const ID = 'daily_digest'
const DAY_MS = 86_400_000

/** The digest of one client for the 24 hours before `now`. Pure: the store is passed in. */
export async function buildDigest(store, tenant, now) {
  const since = utcStamp(now - DAY_MS)
  const usage = await store.usage(tenant.id, since)
  const leads = (await store.listLeads(tenant.id, { limit: 500 })).filter(l => l.created_at >= since)
  return {
    client: tenant.name,
    since,
    turns: Number(usage.runs),
    cost_usd: Math.round(Number(usage.cost_usd) * 10_000) / 10_000,
    new_leads: leads.length,
  }
}

/** True when this client's digest is due: the hour has come (UTC) and today's was not sent. */
export function due(now, hourUtc, lastDay) {
  const d = new Date(now)
  return d.getUTCHours() >= hourUtc && lastDay !== d.toISOString().slice(0, 10)
}

/**
 * One pass over the clients. Safe to call every minute: it posts at most once per client per day.
 * @returns {Promise<{ sent: number, failed: number }>}
 */
export async function tick(press, { now = Date.now(), deadline = Date.now() + 50_000, fetchFor = tenant => pluginFetch(press, tenant, ID), logger } = {}) {
  const out = { sent: 0, failed: 0 }
  for (const tenant of press.store.listTenants()) {
    if (Date.now() > deadline) break
    if (!press.registry.isEnabled(tenant, ID)) continue
    const s = press.registry.settingsFor(tenant, ID)
    if (!s.webhook_url) continue
    const today = new Date(now).toISOString().slice(0, 10)
    try {
      if (!due(now, clamp(Number(s.hour_utc), 8, 0, 23), await press.store.kvGet(tenant.id, 'daily_digest', 'last_day'))) continue
      const res = await fetchFor(tenant)(String(s.webhook_url), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(await buildDigest(press.store, tenant, now)),
      })
      if (!res.ok) throw new Error(`webhook answered HTTP ${res.status}`)
      // Written only after the webhook accepted it: a failure is tried again on the next pass.
      await press.store.kvSet(tenant.id, 'daily_digest', 'last_day', today)
      out.sent++
    } catch (e) {
      out.failed++
      logger?.warn?.('daily_digest: %s: %s', tenant.slug, e?.message ?? e)
    }
  }
  return out
}

export default definePressPlugin({
  id: ID,
  name: 'Daily digest',
  description: 'Posts a daily summary (turns, cost, new leads) to a webhook you choose.',
  version: '1.0.0',
  category: 'examples',
  // The webhook host is the client's choice, so the permission cannot name it.
  // Private addresses stay blocked by the egress check.
  permissions: ['network:*', 'storage'],
  settings: [
    { key: 'webhook_url', label: 'Webhook URL', type: 'string', help: 'An https URL that accepts a JSON POST. Empty: no digest.' },
    { key: 'hour_utc', label: 'Hour to send (UTC, 0 to 23)', type: 'number', default: 8 },
  ],
  setup(ctx) {
    const { press } = ctx
    // The host calls this on its own timer, and on /press/cron/tick where there is no timer (serverless).
    if (press.registerJob) ctx.effect(() => press.registerJob(ID, opts => tick(press, { ...opts, logger: ctx.logger })))
    if (process.env.CRON_SECRET || process.env.PRESS_CRON_SECRET) return
    const timer = setInterval(() => { void tick(press, { logger: ctx.logger }).catch(e => ctx.logger?.warn?.('daily_digest: %s', e?.message ?? e)) }, 60_000)
    timer.unref?.()
    ctx.effect(() => () => clearInterval(timer))
  },
})
