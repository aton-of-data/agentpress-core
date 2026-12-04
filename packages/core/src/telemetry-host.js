/**
 * Builds the process's Telemetry on Postgres (shared pool from db.js).
 *
 * The host's `apply()` is synchronous, so the Telemetry is returned at once and
 * buffers records (bounded: the oldest are dropped past 20k); the sink is
 * attached when it is ready (`attached`). If Postgres is unreachable the
 * attach is retried with exponential backoff, never fatal to the host.
 *
 * Environment knobs (host config wins over defaults, Studio overrides win over both):
 *   PRESS_LOG_FORMAT=json          also write every record as one JSON line to stdout
 *                                  (Datadog agent, Vector, Fluent Bit, Loki, CloudWatch …)
 *   PRESS_TELEMETRY_CONTENT=none|redacted|full
 *   PRESS_TELEMETRY_RETENTION_DAYS=14
 *
 * @module
 */

import { Telemetry } from './telemetry.js'
import { PgTelemetrySink } from './telemetry-pg.js'
import { pgPoolFromEnv } from './db.js'

const RETRY = { initialMs: 1_000, maxMs: 60_000 }

/**
 * @param {{ store: import('./pgstore.js').PgStore, logger?: any, config?: object, env?: NodeJS.ProcessEnv,
 *   openSink?: () => Promise<import('./telemetry.js').TelemetrySink|undefined>, retry?: { initialMs: number, maxMs: number } }} opts
 * @returns {{ telemetry: Telemetry, attached: Promise<Telemetry> }}
 */
export function createTelemetry({ store, logger, config = {}, env = process.env, openSink, retry = RETRY }) {
  const cfg = { ...config }
  if (env.PRESS_LOG_FORMAT === 'json') cfg.stdout = true
  if (env.PRESS_TELEMETRY_CONTENT) cfg.captureContent = env.PRESS_TELEMETRY_CONTENT
  if (env.PRESS_TELEMETRY_RETENTION_DAYS) cfg.retentionDays = Number(env.PRESS_TELEMETRY_RETENTION_DAYS)
  const telemetry = new Telemetry({
    deferred: true, logger, config: cfg,
    // setSetting is async: a failed save is logged, never thrown into a request.
    settings: { get: (k, d) => store.getSetting(k, d), set: (k, v) => Promise.resolve(store.setSetting(k, v)).catch(e => logger?.warn?.('press telemetry: saving settings failed: %s', e?.message ?? e)) },
    audit: (actor, action, opts) => store.audit(actor, action, opts),
  })
  openSink ??= async () => {
    const pool = await pgPoolFromEnv({ env, logger })
    return pool ? new PgTelemetrySink({ pool, logger }) : undefined
  }
  const attached = (async () => {
    // The store loads its settings cache asynchronously: read the admin's overrides once it has.
    if (store.ready) {
      await store.ready
      telemetry.overrides = store.getSetting('telemetry', {}) ?? {}
    }
    for (let delay = retry.initialMs; ; delay = Math.min(delay * 2, retry.maxMs)) {
      try {
        const sink = await openSink()
        if (!sink) throw Object.assign(new Error('no DATABASE_URL / POSTGRES_URL'), { fatal: true })
        await telemetry.init(sink)
        break
      } catch (e) {
        if (e.fatal) throw e
        logger?.warn?.('press telemetry: postgres unavailable (%s); buffering, retrying in %dms', e?.message ?? e, delay)
        await new Promise(r => setTimeout(r, delay).unref())
      }
    }
    logger?.info?.('press telemetry: storage=%s content=%s retention=%dd stdout=%s', telemetry.storage, telemetry.settings.captureContent, telemetry.settings.retentionDays, telemetry.settings.stdout)
    return telemetry
  })()
  attached.catch(e => logger?.warn?.('press telemetry: disabled, no storage: %s', e?.message ?? e))
  return { telemetry, attached }
}
