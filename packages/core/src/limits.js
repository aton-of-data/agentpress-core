/**
 * In-process abuse limits for the public surface. One process, one memory:
 * behind several replicas, put the same limits in the load balancer too.
 *
 * @module
 */

/**
 * Fixed-window counter per key. Memory is bounded: when `maxKeys` is reached
 * the oldest windows are dropped first (Map keeps insertion order).
 */
export class RateLimiter {
  /** @param {{ limit: number, windowMs?: number, maxKeys?: number, now?: () => number }} opts */
  constructor({ limit, windowMs = 60_000, maxKeys = 50_000, now = Date.now }) {
    this.limit = limit
    this.windowMs = windowMs
    this.maxKeys = maxKeys
    this.now = now
    /** @type {Map<string, { start: number, count: number }>} */
    this.windows = new Map()
  }

  /** @returns {{ ok: boolean, retryAfterS: number }} */
  hit(key) {
    const t = this.now()
    let w = this.windows.get(key)
    if (!w || t - w.start >= this.windowMs) {
      this.windows.delete(key)
      w = { start: t, count: 0 }
      this.windows.set(key, w)
      if (this.windows.size > this.maxKeys) this.windows.delete(this.windows.keys().next().value)
    }
    w.count++
    return { ok: w.count <= this.limit, retryAfterS: Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000)) }
  }
}

/** Caps work in flight, per key and in total. `tryAcquire` never waits. */
export class ConcurrencyGate {
  /** @param {{ perKey: number, total: number }} opts */
  constructor({ perKey, total }) {
    this.perKey = perKey
    this.total = total
    this.inFlight = 0
    /** @type {Map<string, number>} */
    this.byKey = new Map()
  }

  /** @returns {(() => void) | undefined} a release function, or undefined when full */
  tryAcquire(key) {
    const n = this.byKey.get(key) ?? 0
    if (n >= this.perKey || this.inFlight >= this.total) return undefined
    this.byKey.set(key, n + 1)
    this.inFlight++
    let released = false
    return () => {
      if (released) return
      released = true
      this.inFlight--
      const left = (this.byKey.get(key) ?? 1) - 1
      if (left <= 0) this.byKey.delete(key)
      else this.byKey.set(key, left)
    }
  }
}

/**
 * The client address for rate limiting. `X-Forwarded-For` is only honoured
 * when the operator says a trusted proxy sets it; otherwise anyone could
 * pick their own bucket.
 */
export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim()
    if (xff) return xff
  }
  return req.socket?.remoteAddress ?? 'unknown'
}
