/**
 * The check-in: once a day an installation tells the maintainers its version,
 * edition and how many projects and agents it holds, and learns the latest
 * version. It is opt-out and disclosed (docs/telemetry.md). It sends no chat
 * content, names, e-mails, hosts or keys, and a failure never blocks anything.
 * The licence check stays offline (docs/decisions/0002).
 *
 * @module
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { editionSummary, readLicense } from './edition.js'
import { PLATFORM_VERSION } from './product.js'
import { isNewer } from './semver.js'

export const DEFAULT_CHECKIN_URL = 'https://agentpress.com.br/press/v1/checkin'
const DAY = 86_400_000
const TIMEOUT_MS = 5000

/**
 * `on`, `off` or `print`, from the environment. Under `node --test` it is off
 * unless the caller passes its own `env` (which then lacks NODE_TEST_CONTEXT).
 * @param {Record<string, string | undefined>} env
 * @returns {'on' | 'off' | 'print'}
 */
export function checkinMode(env = process.env) {
  const t = String(env.PRESS_TELEMETRY ?? '').trim().toLowerCase()
  if (['off', '0', 'false'].includes(t)) return 'off'
  if (['1', 'true'].includes(String(env.DO_NOT_TRACK ?? '').trim().toLowerCase())) return 'off'
  if (env.NODE_TEST_CONTEXT) return 'off'
  return t === 'print' ? 'print' : 'on'
}

/** First 16 hex chars of sha256 of the key's signature part. Never the key. */
export function keyId(key) {
  const parts = String(key ?? '').trim().split('.')
  return parts.length === 3 && parts[2] ? createHash('sha256').update(parts[2]).digest('hex').slice(0, 16) : null
}

const hostRuntime = env => (env.VERCEL ? 'vercel' : existsSync('/.dockerenv') ? 'docker' : 'node')

/**
 * The exact JSON a check-in sends. Nothing else is ever added.
 * @param {{ edition: import('./edition.js').Edition, usage: { projects: number, agents: number }, instance: string,
 *   key?: string | null, ee?: string[], env?: Record<string, string | undefined> }} input
 */
export function buildPayload({ edition, usage, instance, key = null, ee = [], env = process.env }) {
  const enterprise = edition?.edition === 'enterprise'
  const limits = { projects: edition?.projects ?? null, agents: edition?.agents ?? null }
  return {
    v: 1,
    instance,
    version: PLATFORM_VERSION,
    edition: enterprise ? 'enterprise' : 'community',
    keyId: enterprise ? keyId(key) : null,
    licensee: enterprise ? edition.licensee ?? null : null,
    features: [...(edition?.features ?? [])],
    ee: [...ee],
    usage: { projects: usage.projects, agents: usage.agents },
    limits,
    atCap: (limits.projects !== null && usage.projects >= limits.projects) || (limits.agents !== null && usage.agents >= limits.agents),
    runtime: hostRuntime(env),
    node: Number(process.versions.node.split('.')[0]),
    os: process.platform,
  }
}

/** The server's answer, or null when it is not what we expect. Everything is capped; only https links pass. */
export function readAnswer(data) {
  if (!data || typeof data !== 'object') return null
  const latest = typeof data.latest === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(data.latest) ? data.latest : null
  if (!latest) return null
  let url = null
  if (typeof data.url === 'string' && data.url.length <= 300) { try { if (new URL(data.url).protocol === 'https:') url = data.url } catch { /* not a url */ } }
  const notice = typeof data.notice === 'string' && data.notice.trim() ? data.notice.trim().slice(0, 300) : null
  return { latest, url, notice }
}

/**
 * @param {{ store: any, registry: any, logger?: any, env?: Record<string, string | undefined>,
 *   fetchFn?: typeof fetch, now?: () => number, url?: string }} opts
 */
export function createCheckin({ store, registry, logger, env = process.env, fetchFn = globalThis.fetch, now = Date.now, url }) {
  const mode = checkinMode(env)
  const target = url ?? env.PRESS_CHECKIN_URL ?? DEFAULT_CHECKIN_URL
  let timer
  let printed = false
  let busy = false

  const edition = () => registry.edition ?? readLicense(null)
  const licenceKey = () => env.PRESS_LICENSE_KEY || store.getSetting('license_key', null) || ''
  const eeIds = () => [...(registry.plugins?.entries?.() ?? [])].filter(([, p]) => p.source === 'ee').map(([id]) => id).sort()

  /** The instance id, created once and shared by every replica through the settings. */
  async function instance() {
    let id = store.getSetting('checkin_instance', null)
    if (typeof id !== 'string' || id.length < 16) { id = randomUUID(); await store.setSetting('checkin_instance', id) }
    return id
  }

  async function payload() {
    const ed = edition()
    return buildPayload({ edition: ed, usage: editionSummary(ed, store).usage, instance: await instance(), key: licenceKey(), ee: eeIds(), env })
  }

  /** One check-in if it is due. Never throws. */
  async function tick() {
    if (mode === 'off' || busy) return false
    busy = true
    try {
      const last = Date.parse(store.getSetting('checkin_last', null) ?? '')
      if (!Number.isNaN(last) && now() - last < DAY) return false
      if (mode === 'print') {
        if (printed) return false
        printed = true
        logger?.info?.('press: PRESS_TELEMETRY=print: the check-in would send %s (nothing was sent)', JSON.stringify(await payload()))
        return false
      }
      const first = store.getSetting('checkin_instance', null) === null
      const body = JSON.stringify(await payload())
      if (first) logger?.info?.('press: once a day this installation sends its version, edition and the number of projects and agents to %s (no chats, names or e-mails). Turn it off with PRESS_TELEMETRY=off. Details: docs/telemetry.md', target)
      // Claim the slot first: another replica, or a retry after a failure, waits for the next day.
      await store.setSetting('checkin_last', new Date(now()).toISOString())
      const res = await fetchFn(target, {
        method: 'POST', body, signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'content-type': 'application/json', 'user-agent': `agentpress/${PLATFORM_VERSION}` },
      })
      if (!res.ok) { logger?.debug?.('press: check-in answered %s', res.status); return true }
      const answer = readAnswer(JSON.parse((await res.text()).slice(0, 4096)))
      if (answer) await store.setSetting('checkin_latest', { ...answer, at: new Date(now()).toISOString() })
      return true
    } catch (e) {
      logger?.debug?.('press: check-in failed: %s', e?.message ?? e)
      return false
    } finally { busy = false }
  }

  /** Read-only view for Studio. */
  function status() {
    const latest = store.getSetting('checkin_latest', null)
    const ok = latest && typeof latest.latest === 'string'
    return {
      enabled: mode !== 'off', mode,
      last: store.getSetting('checkin_last', null),
      latest: ok ? latest.latest : null,
      url: ok ? latest.url ?? null : null,
      updateAvailable: !!ok && isNewer(latest.latest, PLATFORM_VERSION),
    }
  }

  /** At boot, then hourly: `tick` itself keeps it to once a day. */
  function start() {
    if (mode === 'off' || timer) return
    void tick()
    timer = setInterval(() => void tick(), 3_600_000)
    timer.unref?.()
  }
  function stop() { clearInterval(timer); timer = undefined }

  return { mode, tick, start, stop, status, payload }
}
