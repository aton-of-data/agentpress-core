/**
 * HTTP surface, registered on dsh's own webserver (`ctx.webServer`):
 *
 *   /press/api/*     Studio admin API — bearer token, RBAC per client
 *   /press/v1/*      public chat API used by the white-label web app (SSE)
 *   /press/studio/*  Studio (static)
 *   /c/<slug>        a client's white-label chat page (static + theme)
 *
 * @module
 */

import { timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { can, GLOBAL_ROLES, PERMISSIONS, TENANT_ROLES, setRoleSource, customRoles, customRolesProblems, findRole, validateLocalPolicy, validateGlobalPolicy, visibleTenantIds, DEFAULT_GLOBAL_POLICY, effectivePolicy, KNOWLEDGE_TOOL } from './policy.js'
import { SIGNIN_CALLBACK_PATH, finishSignIn, signInMethods, startSignIn } from './signin.js'
import { CALLBACK_PATH, connectionView, disconnect, finishConnection, oauthClient, readConnectionState, startConnection } from './connections.js'
import { exportBlueprint, importBlueprint, rulesProblems, sectionsInReview, storedSpec, syncOpenBranches, validateSpec } from './blueprints.js'
import { NETWORK_MODES } from './plugins.js'
import { ConcurrencyGate, RateLimiter, clientIp } from './limits.js'
import { extractBrand } from './brand.js'
import providers from './providers.cjs'
import { DUMMY_HASH, hashPassword, passwordProblem, verifyPassword } from './password.js'
import { completeFirstAccess, firstAccessStatus } from './first-access.js'
import { keyNames } from './provider-keys.js'
import { UPLOAD_TYPES } from './ingest.js'
import { createHash, randomBytes } from 'node:crypto'
import { NOOP_TELEMETRY } from './telemetry.js'
import { EMAIL_LIMITS, EMAIL_TEMPLATES, renderEmail, sampleEmail } from './email.js'
import { EVALS_KEY, dumpEvalSuite, generateEvalSuite, parseEvalSuite, reportMarkdown, runEvalSuite } from './evals.js'
import { readJudgments, writeJudgments } from './retrieval.js'
import { telemetryRoutes } from './telemetry-http.js'
import { CONSTRUCT, TRACKS, applySection, applySections, assignRelease, describeDiff, draftKey, isSection, parseSections, rolloutProblems, rolloutView, sectionChanges, sectionRevision, sectionsChanges, specDiff, widenedVersions } from './releases.js'
import { utcStamp } from './time.js'
import { cleanLead, REMOVED } from './leads.js'
import { PLATFORM_VERSION, PRODUCT } from './product.js'
import { ANALYTICS_STUB, discoverSite, trimSlashes } from './site.js'
import { acceptLocale, catalogFor, LOCALES, matchLocale, SOURCE, translateMessage } from './i18n.js'
import { createCheckin } from './checkin.js'
import { agentCapacityProblem, editionSummary, readLicense, hasFeature } from './edition.js'

const { publicCatalog } = providers

export class HttpError extends Error {
  constructor(status, message, headers = {}) { super(message); this.status = status; this.headers = headers }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' }

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/

/** Headers every response carries. */
const BASE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  // Browsers ignore HSTS over plain http, so this is harmless on localhost.
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'cross-origin-resource-policy': 'same-site',
}
/** Studio holds an admin token: no framing, scripts only from this origin. */
const STUDIO_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
/** The client chat is meant to be embedded in the client's own site, so it may be framed. */
const CHAT_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'"
/** The landing page (apps/site): its own scripts, the public chat API on the same origin. */
const SITE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
const escHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const API_CSP = "default-src 'none'; frame-ancestors 'none'"

/**
 * The ONE place a message for a person leaves the API: `res.pressLocale` (the
 * `x-press-locale` header, a page's Accept-Language, or the client's language
 * for a visitor) turns an `error` text or a plain error page into that language.
 * No locale, no change: an API client keeps Portuguese.
 */
function localized(res, status, body) {
  const locale = res.pressLocale
  if (!locale || locale === SOURCE) return body
  const catalog = catalogFor(locale)
  if (typeof body === 'string') return status >= 400 ? translateMessage(body, catalog) : body
  if (body && typeof body === 'object' && typeof body.error === 'string') return { ...body, error: translateMessage(body.error, catalog) }
  return body
}

function send(res, status, body, headers = {}) {
  body = localized(res, status, body)
  const isStr = typeof body === 'string' || Buffer.isBuffer(body)
  res.writeHead(status, { ...BASE_HEADERS, 'content-type': isStr ? 'text/plain; charset=utf-8' : 'application/json', 'cache-control': 'no-store', 'content-security-policy': API_CSP, ...(status === 413 ? { connection: 'close' } : {}), ...headers })
  res.end(isStr ? body : JSON.stringify(body))
}

/** A visitor reads the CLIENT's language (`spec.language`), never their browser's. */
const visitorLocale = t => matchLocale((t.published ?? {}).language)

const decode = s => { try { return decodeURIComponent(s) } catch { throw new HttpError(400, 'URL malformada') } }

async function readBody(req, limit = 2_000_000) {
  const chunks = []
  let size = 0
  for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'corpo grande demais'); chunks.push(c) }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!raw) return {}
  if ((req.headers['content-type'] ?? '').includes('json')) {
    try { return JSON.parse(raw) } catch { throw new HttpError(400, 'JSON inválido') }
  }
  return { raw }
}

/**
 * Open an SSE stream. A comment line every 15 s keeps proxies from closing a
 * long turn. A visitor who disconnects does not cancel the turn: the answer is
 * still stored and shows up in their history on reload.
 */
function sse(res) {
  res.writeHead(200, { ...BASE_HEADERS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
  const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n') }, 15_000)
  ping.unref?.()
  res.on('close', () => clearInterval(ping))
  const emit = e => { if (!res.writableEnded && !res.destroyed) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`) }
  emit.close = () => { clearInterval(ping); if (!res.writableEnded) res.end() }
  return emit
}

/** Tiny method+pattern router: `/tenants/:id/knowledge/:doc`. */
function router(routes) {
  const compiled = routes.map(([method, pattern, fn]) => {
    const keys = []
    const re = new RegExp('^' + pattern.replace(/:[a-zA-Z]+/g, m => { keys.push(m.slice(1)); return '([^/]+)' }) + '/?$')
    return { method, re, keys, fn, pattern }
  })
  return (method, path) => {
    for (const r of compiled) {
      if (r.method !== method) continue
      const m = r.re.exec(path)
      if (m) return { fn: r.fn, pattern: r.pattern, params: Object.fromEntries(r.keys.map((k, i) => [k, decode(m[i + 1])])) }
    }
    return undefined
  }
}

/** Coerce a Studio form value to the declared setting type; refuse what cannot be. */
function coerceSetting(f, v) {
  switch (f.type) {
    case 'number': {
      const n = Number(v)
      if (!Number.isFinite(n)) throw new HttpError(400, `${f.label ?? f.key}: número inválido`)
      return n
    }
    case 'boolean': return v === true || v === 'true' || v === 'on'
    case 'select':
      if (!(f.options ?? []).includes(v)) throw new HttpError(400, `${f.label ?? f.key}: opção inválida`)
      return v
    case 'json':
      if (typeof v !== 'string') return v
      try { return JSON.parse(v) } catch { throw new HttpError(400, `${f.label ?? f.key}: JSON inválido`) }
    default: return String(v ?? '').slice(0, 10_000)
  }
}

const maskSecrets = (def, settings) => Object.fromEntries(Object.entries(settings ?? {}).map(([k, v]) => {
  const f = (def?.settings ?? []).find(x => x.key === k)
  return [k, f?.type === 'secret' && v ? '••••••' : v]
}))

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ store: import('./pgstore.js').PgStore, registry: import('./plugins.js').PluginRegistry, runtime: import('./runtime.js').TurnRuntime, channels: Map<string, any>, staticRoot: string, llmMode: string, publicUrl: string, limits?: object }} deps
 */
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+|localhost)$/
/** Hashed client IP for telemetry: enough to correlate abuse, not to identify a visitor. */
const ipHash = ip => (ip ? createHash('sha256').update(`agentpress|${ip}`).digest('hex').slice(0, 16) : undefined)

/**
 * `PRESS_AUTH_DISABLED=1` turns off the Studio token for LOCAL development:
 * every request from this machine acts as the first platform admin. It is
 * refused unless the server listens on loopback only, and it never applies to
 * a request that came through a proxy or from another address.
 */
export function authDisabledFromEnv(env = process.env, logger) {
  if (env.PRESS_AUTH_DISABLED !== '1') return false
  const host = env.PRESS_HOST ?? '127.0.0.1'
  if (!LOOPBACK.test(host)) {
    logger?.warn?.('press: PRESS_AUTH_DISABLED=1 IGNORED: the server listens on %s, not loopback. The Studio token stays required.', host)
    return false
  }
  if (env.NODE_ENV === 'production') {
    logger?.warn?.('press: PRESS_AUTH_DISABLED=1 IGNORED because NODE_ENV=production.')
    return false
  }
  logger?.warn?.('press: ⚠ PRESS_AUTH_DISABLED=1: Studio accepts requests from this machine WITHOUT a token (as the platform admin). Local development only.')
  return true
}

export function installHttp(ctx, { boot, store, registry, runtime, channels, staticRoot, llmMode, catalog, llm: liveLlm, providerKeys, onProviderKeys, publicUrl, limits = {}, turns: sharedTurns, knowledge: kbService, assistant, telemetry = NOOP_TELEMETRY, jobs = new Map(), checkin = null, authDisabled = authDisabledFromEnv(process.env, ctx.logger) }) {
  // Tests boot the routes without a host: the registry carries the knowledge service, no assistant.
  const knowledge = kbService ?? registry.knowledge
  if (!knowledge) throw new Error('press: installHttp needs a knowledge service (kbService or registry.knowledge)')
  /** Knowledge errors from bad input are the caller's, not a server fault. */
  // Driver/system errors (they carry a `code`) stay internal: logged with a reference, never echoed.
  const kb = async fn => { try { return await fn() } catch (e) { throw e instanceof HttpError || e?.code ? e : new HttpError(400, String(e?.message ?? e).slice(0, 500)) } }
  /** The model catalog and mode as they are now: they change when a key is saved in Studio. */
  const llm = liveLlm ?? { get mode() { return llmMode }, get catalog() { return catalog } }
  const audit = (user, action, tenantId, detail) => store.audit(user ? `user:${user.email}` : 'anonymous', action, { tenantId, detail })
  const L = { trustProxy: false, chatPerMinutePerIp: 20, chatPerMinutePerVisitor: 10, maxConcurrentTurnsPerTenant: 8, maxConcurrentTurns: 64, ...limits }
  const chatByIp = new RateLimiter({ limit: L.chatPerMinutePerIp })
  const chatByVisitor = new RateLimiter({ limit: L.chatPerMinutePerVisitor })
  const readsByIp = new RateLimiter({ limit: 120 })
  const authFailsByIp = new RateLimiter({ limit: 30 })
  // Sign-in: few attempts per address and per account, so a password cannot be guessed online.
  const loginByIp = new RateLimiter({ limit: 10 })
  /** First-access attempts for the whole instance, whatever IP they claim (a cap a forged X-Forwarded-For cannot dodge). */
  const firstAccessAll = new RateLimiter({ limit: 30 })
  const loginByEmail = new RateLimiter({ limit: 10 })
  /** Days a sign-in session lasts. */
  const SESSION_DAYS = Number(process.env.PRESS_SESSION_DAYS) || 14
  /** Failed sign-ins per account in 15 minutes before it is locked for the rest of that window. */
  const LOCKOUT_FAILS = Number(process.env.PRESS_LOCKOUT_FAILS) || 20
  const INVITE = /^inv_[A-Za-z0-9_-]{40,60}$/
  // Shared with channel plugins (see index.js), so WhatsApp turns count against the same caps.
  const turns = sharedTurns ?? new ConcurrencyGate({ perKey: L.maxConcurrentTurnsPerTenant, total: L.maxConcurrentTurns })
  const limit = (limiter, key, message = 'muitas requisições; tente de novo em instantes') => {
    const r = limiter.hit(key)
    if (!r.ok) throw new HttpError(429, message, { 'retry-after': String(r.retryAfterS) })
  }
  const acquireTurn = tenantId => {
    const release = turns.tryAcquire(tenantId)
    if (!release) throw new HttpError(503, 'muitas conversas ao mesmo tempo; tente de novo em instantes', { 'retry-after': '5' })
    return release
  }

  if (authDisabled) void store.audit('system', 'auth.disabled', { detail: { flag: 'PRESS_AUTH_DISABLED', scope: 'loopback requests without a token act as the first platform admin' } })

  async function authenticate(req) {
    const ip = clientIp(req, L.trustProxy)
    const h = req.headers.authorization ?? ''
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : undefined
    let user = token ? await store.userForToken(token) : undefined
    if (!user && !token && authDisabled && LOOPBACK.test(req.socket?.remoteAddress ?? '') && !req.headers['x-forwarded-for'] && !req.headers.forwarded) {
      const admin = (await store.listUsers()).find(u => u.globalRole === 'platform_admin')
      if (admin) return { user: admin, token: undefined, authDisabled: true }
    }
    if (!user) {
      limit(authFailsByIp, ip, 'tentativas demais; aguarde um minuto')
      throw new HttpError(401, 'token ausente ou inválido')
    }
    return { user, token }
  }

  /**
   * May `actor` hand out credentials for `target`? Only if every access the
   * target holds is access the actor could grant: no global role, and every
   * client the target belongs to is one the actor manages. Without this, a
   * client owner who "invites" the platform admin's e-mail receives a token
   * for the platform admin.
   */
  const canManageAccount = (actor, target) => {
    if (can(actor, 'users.global.manage')) return true
    if (target.globalRole) return false
    return Object.keys(target.memberships).every(tid => can(actor, 'users.tenant.manage', tid))
  }

  /** Days an invitation link stays valid (PRESS_INVITE_HOURS, 72 h by default). */
  const INVITE_HOURS = Math.min(Math.max(Number(process.env.PRESS_INVITE_HOURS) || 72, 1), 24 * 14)
  /** A one-time link for `uid` to choose a password. The Studio builds the URL; the token lives in the fragment. */
  const makeInvite = async (actor, uid, why) => {
    const { token, expiresAt } = await store.createInvite(uid, actor.id, { ttlHours: INVITE_HOURS })
    audit(actor, 'user.invite', null, { userId: uid, why, expiresAt })
    return { invite: token, invitePath: `/press/studio/#/convite/${token}`, inviteExpiresAt: expiresAt }
  }

  const tenantOr404 = id => {
    const t = store.getTenant(id) ?? store.getTenantBySlug(id)
    if (!t) throw new HttpError(404, 'cliente não encontrado')
    return t
  }

  /** Blueprint and YAML problems are the caller's input, not a server fault. */
  const blueprintOr400 = async fn => {
    try { return await fn() } catch (e) { throw e instanceof HttpError ? e : new HttpError(e?.status === 402 ? 402 : 400, String(e?.message ?? e).slice(0, 500)) }
  }

  const need = (user, perm, tenantId) => {
    if (!can(user, perm, tenantId)) throw new HttpError(403, `sem permissão: ${perm}`)
  }

  function permsFor(user, tenantId) { return PERMISSIONS.filter(p => can(user, p, tenantId)) }

  // ── releases (see releases.js for the model) ──────────────────────────────
  const releasePolicy = t => {
    const p = registry.policyFor(t)
    return { requireReview: p.requireReleaseReview, allowSelfApproval: p.allowSelfApproval, track: p.releaseTrack, percent: p.releasePercent, mode: p.releaseMode }
  }
  const pluginAddsTools = def => !!(def.tools?.length || def.specTools)
  const SECTION_PERM = { agents: 'agents.edit', rules: 'agents.edit', theme: 'theme.edit', channels: 'channels.edit' }
  const assertSection = section => { if (!isSection(section)) throw new HttpError(400, 'parte inválida'); return section }
  const STAGES = ['stable', ...TRACKS]
  const sameSpec = (a, b) => JSON.stringify(storedSpec(a)) === JSON.stringify(storedSpec(b))
  const text = (v, max) => String(v ?? '').trim().slice(0, max)
  const CARD_LANES = new Set(['backlog', 'waiting', 'done', 'failed'])
  const clampInt = (v, dflt, lo, hi) => { const n = Number(v); return Number.isInteger(n) ? Math.min(hi, Math.max(lo, n)) : dflt }
  const currentRollout = t => ({
    stable: t.publishedVersion,
    ...Object.fromEntries(TRACKS.map(k => [k, t.rollout?.[k] ? { version: t.rollout[k].version, percent: t.rollout[k].percent } : null])),
  })
  /** The spec that track serves now. A canary falls back to stable when that slice is empty. */
  const servingSpec = (t, stage) => {
    if ((stage === 'alpha' || stage === 'beta') && t.rollout?.[stage]?.spec) return storedSpec(t.rollout[stage].spec)
    return storedSpec(t.published ?? {})
  }
  /** The rollout after putting `version` on `stage`; a version lives on one stage only. */
  const placeIn = (cur, stage, version, percent) => {
    const next = { ...cur }
    for (const k of TRACKS) if (next[k]?.version === version) next[k] = null
    if (stage === 'stable') next.stable = version
    else next[stage] = { version, percent }
    return next
  }
  const trackInput = v => (v === null ? null : v === undefined ? undefined : { version: Number(v.version), percent: Number(v.percent) })
  /** Playground runs on this exact draft: the automatic part of "what was tested". */
  const draftEvidence = async t => {
    const key = draftKey(t.draft)
    const [s] = await store.runStats(t.id, { specVersion: key })
    return { key, playground: { runs: s?.runs ?? 0, errors: s?.errors ?? 0, conversations: s?.conversations ?? 0 } }
  }

  /**
   * The one way the audience moves. Widening exposure of a version that was
   * never stable needs an approver when the client requires review; narrowing
   * (halt, lower, roll back to a former stable) only needs `tenant.publish`.
   * `assume` treats one version as approved (validated before the approval is written).
   */
  async function applyRollout(user, t, next, detail = {}, { assume, check = false } = {}) {
    const byNum = new Map((await store.listVersions(t.id)).map(v => [v.version, v]))
    const versionOf = v => (v === assume ? { ...byNum.get(v), status: 'approved' } : byNum.get(v))
    const problems = rolloutProblems(next, versionOf)
    if (problems.length) throw new HttpError(422, problems.join('; '))
    const cur = currentRollout(t)
    const widened = widenedVersions(cur, next, v => !!byNum.get(v)?.promoted_at)
    if (widened.length && releasePolicy(t).requireReview && !can(user, 'tenant.release.approve', t.id)) {
      throw new HttpError(403, `aumentar o público de ${widened.map(v => `v${v}`).join(', ')} exige um aprovador (tenant.release.approve); reduzir ou parar não exige`)
    }
    need(user, 'tenant.publish', t.id)
    if (check) return undefined
    const updated = await store.setRollout(t.id, next)
    runtime.invalidate(t.id)
    audit(user, 'release.rollout', t.id, { before: cur, after: currentRollout(updated), widened, ...detail })
    return rolloutView(updated)
  }

  /** Content hash of the draft: an editor sends back the one they started from, so two editors never overwrite each other. */
  const draftRevision = t => draftKey(storedSpec(t.draft))
  const DRAFT_ACTIONS = ['tenant.draft.update', 'tenant.draft.restore']

  /**
   * The one way the draft changes. Saving what is already there writes nothing
   * (no audit row, no new revision): opening and saving never makes a change.
   */
  async function writeDraft(user, t, spec, { baseRevision, action = 'tenant.draft.update', detail = {} } = {}) {
    need(user, 'tenant.edit', t.id)
    const problems = validateSpec(spec)
    if (problems.length) throw new HttpError(422, problems.join('; '))
    const capacity = agentCapacityProblem(registry.edition, store, t.id, spec)
    if (capacity) throw new HttpError(402, capacity)
    // `plugins` is managed through the plugin routes, never through the draft.
    const next = storedSpec(spec)
    const current = storedSpec(t.draft)
    if (baseRevision && baseRevision !== draftRevision(t)) {
      throw new HttpError(409, 'o rascunho mudou desde que você começou a editar (outra pessoa ou outra aba salvou). Recarregue para ver a versão atual antes de salvar.')
    }
    // Section-level permissions. Theme and channels have their own grant;
    // every OTHER section (agents, persona, skills, HTTP tools, anything new)
    // shapes what the agents do, so it needs agents.edit. Default-deny: a new
    // spec key is protected without anyone remembering to list it here.
    const keys = [...new Set([...Object.keys(next), ...Object.keys(current)])]
    const changedKeys = keys.filter(k => JSON.stringify(next[k]) !== JSON.stringify(current[k]))
    const SECTION_PERMISSION = { theme: 'theme.edit', channels: 'channels.edit', name: 'tenant.edit', language: 'tenant.edit' }
    for (const k of changedKeys) need(user, SECTION_PERMISSION[k] ?? 'agents.edit', t.id)
    const locked = await sectionsInReview(store, t.id, next)
    if (locked.length) throw new HttpError(409, `${locked.map(s => CONSTRUCT[s].label).join(', ')} está em revisão: aprove, recuse ou retire a versão antes de mudar`)
    const from = draftRevision(t)
    // A draft stored by an older version may still carry plugin secrets: any save purges them.
    if (changedKeys.length || t.draft?.plugins !== undefined) await store.updateDraft(t.id, next)
    // The rascunho of each part follows, so what Studio shows is what "Publicar" ships.
    if (changedKeys.length) await syncOpenBranches(store, t.id, { by: user.email })
    if (changedKeys.length) await audit(user, action, t.id, { sections: changedKeys, from, to: draftKey(next), ...detail })
    return { ...await tenantView(store.getTenant(t.id), user), changed: changedKeys }
  }

  /** Submit the draft as a version; without review it goes out at once on `track`. */
  async function submitRelease(user, t, body) {
    need(user, 'tenant.publish', t.id)
    const policy = releasePolicy(t)
    const stage = t.publishedVersion ? String(body.track ?? 'stable') : 'stable'
    if (!STAGES.includes(stage)) throw new HttpError(400, 'trilho inválido: stable, beta ou alpha')
    const percent = stage === 'stable' ? null : Number(body.percent)
    if (stage !== 'stable' && !(Number.isInteger(percent) && percent >= 1 && percent <= 100)) throw new HttpError(400, 'porcentagem inteira entre 1 e 100')
    const summary = text(body.summary, 4000)
    const testing = text(body.testing, 4000)
    if (policy.requireReview && (summary.length < 10 || testing.length < 10)) throw new HttpError(422, 'este cliente exige revisão: descreva o que mudou e o que foi testado (10 caracteres ou mais em cada)')
    if (t.published && sameSpec(t.draft, t.published)) throw new HttpError(409, 'o rascunho é igual à versão estável: nada para enviar')
    const latest = await store.latestRelease(t.id)
    if (latest?.status === 'pending' && sameSpec(latest.spec, t.draft)) throw new HttpError(409, `este rascunho já está em revisão como v${latest.version}`)
    if (latest?.status === 'approved' && sameSpec(latest.spec, t.draft)) throw new HttpError(409, `este rascunho já é a v${latest.version}: ajuste a entrega dela em Versões`)
    const status = policy.requireReview ? 'pending' : 'approved'
    // Without review the version goes out right away: refuse BEFORE writing it,
    // so a rollout that cannot happen (alfa + beta > 100%) leaves no orphan version.
    if (status === 'approved') {
      const upcoming = (latest?.version ?? 0) + 1
      await applyRollout(user, t, placeIn(currentRollout(t), stage, upcoming, percent), {}, { assume: upcoming, check: true })
    }
    const version = await store.submitRelease(t.id, { note: text(body.note, 200) || null, summary: summary || null, testing: testing || null, track: stage, percent, by: user.email, evidence: await draftEvidence(t), status })
    audit(user, 'release.submit', t.id, { version, track: stage, percent, review: policy.requireReview })
    const rollout = status === 'approved' ? await applyRollout(user, t, placeIn(currentRollout(t), stage, version, percent), { version, via: 'submit' }) : undefined
    return { version, status, rollout }
  }

  /**
   * What publishing these parts would ship (a "cut"). Each part comes from its
   * own branch, rebased onto the spec the configured track already serves, so
   * a theme + agents cut does not drop rules that landed on the same slice,
   * and parts left out keep their branch for a later cut. The first version is
   * the whole draft: there is no stable spec to rebase onto.
   * @param {string[]} sections
   */
  async function previewCut(t, sections) {
    const branches = await store.listBranches(t.id, { active: true })
    const firstRelease = !t.publishedVersion
    const overlayOf = section => { const b = branches.find(x => x.section === section); return b ? storedSpec(b.spec) : storedSpec(t.draft) }
    const base = firstRelease ? {} : servingSpec(t, releasePolicy(t).track)
    const merged = firstRelease ? storedSpec(t.draft) : applySections(base, sections, overlayOf)
    const parts = {}
    for (const section of sections) {
      const branch = branches.find(b => b.section === section) ?? null
      const changes = firstRelease ? sectionChanges({}, merged, section, false) : sectionChanges(base, applySection(base, overlayOf(section), section), section, true)
      parts[section] = { branch, changes }
    }
    const changes = firstRelease ? specDiff({}, merged) : sectionsChanges(base, merged, sections, true)
    return { parts, merged, changes, firstRelease, branches }
  }

  /** Parts that have something to publish right now, in CONSTRUCT order. */
  async function changedSections(t) {
    const all = Object.keys(CONSTRUCT)
    const { parts } = await previewCut(t, all)
    return all.filter(k => parts[k].changes.length > 0 && parts[k].branch?.status !== 'review')
  }

  async function previewSection(t, section) {
    const { parts, merged, changes, firstRelease } = await previewCut(t, [section])
    return { branch: parts[section].branch, merged, changes, firstRelease }
  }

  async function settleBranches(tenantId, version, status) {
    for (const b of await store.listBranches(tenantId)) {
      if (b.releaseVersion !== version || b.status !== 'review') continue
      await store.setBranchStatus(tenantId, b.id, { status, releaseVersion: status === 'open' ? null : version })
    }
  }

  /**
   * Publish a cut: one version carrying the picked parts. Branches are created
   * for parts edited before branches existed. Review on: the parts wait
   * together and are approved or refused together. Review off: they merge onto
   * the configured track at once. The first version ships the whole draft.
   * @param {string[]|'all'} want  'all' = every part with changes (simple mode)
   */
  async function publishCut(user, t, want, body = {}) {
    need(user, 'tenant.publish', t.id)
    const firstRelease = !t.publishedVersion
    let sections = want === 'all' || firstRelease ? await changedSections(t) : parseSections(want)
    if (want !== 'all' && !firstRelease) {
      const asked = Array.isArray(want) ? want : String(want ?? '').split(',')
      for (const s of asked.map(x => String(x).trim()).filter(Boolean)) assertSection(s)
    }
    if (!sections.length) throw new HttpError(409, want === 'all' || firstRelease ? 'nada para publicar: o rascunho é igual ao que está no ar' : 'escolha pelo menos uma parte')
    const labels = sections.map(k => CONSTRUCT[k].label)
    let { parts, merged, changes } = await previewCut(t, sections)
    for (const k of sections) {
      if (parts[k].branch?.status === 'review') throw new HttpError(409, `${CONSTRUCT[k].label} já está em revisão`)
      if (!firstRelease && !parts[k].changes.length) throw new HttpError(409, `nada para publicar em ${CONSTRUCT[k].label}`)
    }
    if (!changes.length) throw new HttpError(409, 'nada para publicar')
    const versions = await store.listVersions(t.id)
    if (firstRelease && versions.some(v => v.status === 'pending')) throw new HttpError(409, 'a primeira versão já está em revisão')
    const busy = versions.find(v => v.status === 'pending' && parseSections(v.section).some(k => sections.includes(k)))
    if (busy) throw new HttpError(409, `${parseSections(busy.section).filter(k => sections.includes(k)).map(k => CONSTRUCT[k].label).join(', ')} já está em revisão na v${busy.version}`)
    const policy = releasePolicy(t)
    const stage = firstRelease ? 'stable' : policy.track
    const percent = stage === 'stable' ? null : policy.percent
    // Same rule as submitRelease: a merge that cannot be delivered must fail before any branch is marked merged.
    if (!policy.requireReview) {
      const upcoming = Math.max(0, ...versions.map(v => v.version)) + 1
      await applyRollout(user, t, placeIn(currentRollout(t), stage, upcoming, percent), {}, { assume: upcoming, check: true })
    }
    const tied = []
    for (const k of sections) {
      let branch = parts[k].branch
      if (!branch) {
        need(user, SECTION_PERM[k], t.id)
        const base = storedSpec(t.published ?? t.draft)
        const spec = t.publishedVersion ? applySection(structuredClone(base), storedSpec(t.draft), k) : storedSpec(t.draft)
        branch = (await store.openBranch(t.id, { section: k, spec, baseVersion: t.publishedVersion || 0, by: user.email })).branch
      }
      tied.push(branch)
    }
    const fallback = labels.length === 1 ? `${labels[0]}: atualização` : `${labels.join(' + ')}: atualização`
    const summaryIn = text(body.summary, 4000) || describeDiff(changes) || fallback
    const summary = summaryIn.length >= 10 ? summaryIn : `${fallback} pronta para revisão`
    const ev = await draftEvidence(t)
    const testing = text(body.testing, 4000) || (ev.playground.runs
      ? `Playground: ${ev.playground.runs} mensagem(ns), ${ev.playground.errors} com erro.`
      : 'Sem conversas de teste no playground.')
    const status = policy.requireReview ? 'pending' : 'approved'
    const version = await store.submitRelease(t.id, {
      note: text(body.note, 200) || null, summary, testing, track: stage, percent, by: user.email,
      evidence: ev, status, spec: merged, section: sections.join(','),
    })
    const next = status === 'pending' ? 'review' : 'merged'
    if (firstRelease) for (const b of await store.listBranches(t.id, { active: true })) if (!tied.some(x => x.id === b.id)) tied.push(b)
    for (const b of tied) await store.setBranchStatus(t.id, b.id, { status: next, releaseVersion: version })
    const held = Object.keys(CONSTRUCT).filter(k => !sections.includes(k))
    audit(user, 'release.submit', t.id, { version, track: stage, percent, review: policy.requireReview, section: sections.join(','), sections, cut: sections.length > 1 || undefined })
    const fresh = store.getTenant(t.id)
    const rollout = status === 'approved' ? await applyRollout(user, fresh, placeIn(currentRollout(fresh), stage, version, percent), { version, via: sections.length > 1 ? 'cut' : 'section', section: sections.join(',') }) : undefined
    return { version, status, rollout, section: sections.join(','), sections, held: (await changedSections(fresh)).filter(k => held.includes(k)) }
  }

  /** Publish one construct part: a cut of one. */
  const publishSection = (user, t, section, body = {}) => { assertSection(section); return publishCut(user, t, [section], body) }

  /** The client and plugin of a connection request, after the same checks as changing its settings. */
  const connectable = (user, params) => {
    const t = tenantOr404(params.id)
    need(user, 'plugins.configure', t.id)
    const def = registry.get(params.pid)
    if (!def?.connection) throw new HttpError(404, 'este plugin não tem conexão')
    if (!registry.isEnabled(t, def.id)) throw new HttpError(409, `ligue o plugin ${def.name} antes de conectar`)
    return { t, def }
  }
  // Nobody hands out a role that can do more than they can: a custom role with
  // users.*.manage must not mint a platform administrator or a client owner.
  const canGrantRole = (user, scope, roleId, tenantId) => {
    const r = findRole(scope, roleId)
    if (!r) return false
    const covered = PERMISSIONS.filter(p => r.grants.some(g => g === '*' || g === p || (g.endsWith('.*') && p.startsWith(g.slice(0, -1)))))
    return covered.every(p => (scope === 'global' ? can(user, p) : can(user, p, tenantId)))
  }
  // A paid feature (docs/editions.md). 402 like the caps. No edition (tests, embedding) allows all.
  const needFeature = feature => {
    if (registry.edition && !hasFeature(registry.edition, feature)) {
      throw new HttpError(402, `recurso da edição Enterprise (${feature}); instale uma chave em Configuração da rede → Licença e edição`)
    }
  }
  // Custom roles live in the setting `custom_roles`; `can` reads them through this source.
  setRoleSource(() => store.getSetting('custom_roles', []))
  const rolesView = () => {
    const pick = table => Object.entries(table).map(([id, v]) => ({ id, label: v.label, grants: v.grants }))
    let editable = true
    try { needFeature('custom_roles') } catch { editable = false }
    return { builtin: { global: pick(GLOBAL_ROLES), tenant: pick(TENANT_ROLES) }, custom: customRoles(), permissions: PERMISSIONS, editable }
  }
  // Audit export (Enterprise `audit_export`): a download, oldest row first, at most AUDIT_EXPORT_MAX rows.
  const AUDIT_EXPORT_MAX = 100_000
  const csvCell = v => {
    let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
  }
  const auditExport = async ({ user, query, res, tenantId, name, chain }) => {
    needFeature('audit_export')
    const format = query.get('format') || 'jsonl'
    if (!['csv', 'jsonl'].includes(format)) throw new HttpError(400, 'format deve ser csv ou jsonl')
    const bound = (key, end) => {
      const raw = query.get(key)
      if (!raw) return undefined
      const day = /^\d{4}-\d{2}-\d{2}$/.test(raw)
      const d = new Date(day ? `${raw}T${end ? '23:59:59.999' : '00:00:00.000'}Z` : raw)
      if (!/^\d{4}-\d{2}-\d{2}/.test(raw) || Number.isNaN(d.getTime())) throw new HttpError(400, `${key} deve ser uma data ISO`)
      return d.toISOString()
    }
    const from = bound('from', false)
    const to = bound('to', true)
    const rows = await store.exportAudit(tenantId, { from, to, limit: AUDIT_EXPORT_MAX })
    const headers = {}
    if (chain) { const broken = await store.verifyAudit(); headers['x-audit-chain'] = broken === null ? 'ok' : `broken:seq ${broken}` }
    await audit(user, 'audit.export', tenantId, { format, rows: rows.length, ...(from ? { from } : {}), ...(to ? { to } : {}) })
    const cols = ['seq', 'at', 'actor', 'tenant_id', 'action', 'detail', 'prev_hash', 'hash']
    const body = format === 'csv'
      ? [cols.join(','), ...rows.map(r => cols.map(c => csvCell(r[c])).join(','))].join('\r\n') + '\r\n'
      : rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '')
    send(res, 200, body, {
      ...headers,
      'content-type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson',
      'content-disposition': `attachment; filename="audit-${name}-${new Date().toISOString().slice(0, 10)}.${format}"`,
    })
    return undefined
  }
  const OFF_CHECKIN = { enabled: false, mode: 'off', last: null, latest: null, url: null, updateAvailable: false }
  const checkinView = () => checkin?.status() ?? OFF_CHECKIN
  const usageReport = () => (checkin ? checkin.payload() : createCheckin({ store, registry, env: {} }).payload())
  const connectionCall = async fn => { try { return await fn() } catch (e) { throw e.status ? new HttpError(e.status, e.message) : e } }

  async function tenantView(t, user) {
    const policy = registry.policyFor(t)
    const plugins = registry.catalog().filter(p => p.mode !== 'blocked' && registry.get(p.id)?.scope !== 'network').map(p => {
      const local = store.getTenantPlugin(t.id, p.id)
      const def = registry.get(p.id)
      const net = maskSecrets(def, p.global.settings)
      // Each field says where its value comes from, so Studio can show
      // "definido na rede" / "travado pela rede" instead of a bare input.
      const settingsSchema = p.settings.filter(f => f.scope !== 'global' && !f.managed).map(f => ({
        ...f, locked: p.locked.includes(f.key),
        networkValue: f.type !== 'secret' && net[f.key] !== undefined ? net[f.key] : undefined,
      }))
      const own = maskSecrets(def, local?.settings ?? {})
      for (const k of p.locked) { delete own[k]; if (net[k] !== undefined) own[k] = net[k] }
      return {
        id: p.id, name: p.name, category: p.category, description: p.description, settingsSchema,
        tools: p.tools, permissions: p.permissions, mode: p.mode, required: p.mode === 'required',
        allowedGlobally: !policy.deniedPlugins.includes(p.id) || p.mode === 'required',
        enabled: registry.isEnabled(t, p.id, policy), locked: policy.lockedPlugins.includes(p.id),
        missingSecrets: settingsSchema.filter(f => f.type === 'secret' && f.required && !(local?.settings ?? {})[f.key]).map(f => f.label),
        settings: own, connection: connectionView(registry, t, def),
      }
    })
    const latest = await store.latestRelease(t.id)
    const lastEdit = await store.lastAudit(t.id, DRAFT_ACTIONS)
    return {
      // Plugin settings (secrets included) live in the plugin tables and are
      // shown masked under `plugins`; a spec stored before that rule may
      // still carry them, so the view never returns `spec.plugins`.
      id: t.id, slug: t.slug, name: t.name, status: t.status, draft: registry.currentSpec(storedSpec(t.draft)), publishedVersion: t.publishedVersion,
      hasUnpublished: !sameSpec(t.draft, t.published), publicKey: t.publicKey,
      draftRevision: draftRevision(t),
      draftEdit: lastEdit && lastEdit.detail.to === draftRevision(t) ? { at: lastEdit.at, by: lastEdit.actor.replace(/^user:/, ''), restoredFrom: lastEdit.detail.version ?? null } : null,
      release: {
        ...releasePolicy(t), rollout: rolloutView(t), pending: (await store.pendingReviews(t.id)).get(t.id) ?? 0,
        // The draft as already submitted, so Studio says "v8 em revisão" instead of offering to send it again.
        draftVersion: latest && sameSpec(latest.spec, t.draft) && ['pending', 'approved'].includes(latest.status) ? { version: latest.version, status: latest.status } : null,
      },
      policy: t.policy, effectivePolicy: policy, plugins, usage: await store.usage(t.id), networkRules: store.getSetting('network_rules', []),
      chatUrl: `${publicUrl}/c/${t.slug}`, permissions: permsFor(user, t.id), updatedAt: t.updatedAt,
      sections: await sectionsOf(t),
    }
  }

  /** Per construct part: how many changes are waiting, and the open branch if there is one. */
  async function sectionsOf(t) {
    const branches = await store.listBranches(t.id, { active: true })
    const draft = storedSpec(t.draft)
    const stable = storedSpec(t.published ?? {})
    const stage = t.publishedVersion ? releasePolicy(t).track : 'stable'
    const base = t.publishedVersion ? servingSpec(t, stage) : {}
    const sections = {}
    for (const section of Object.keys(CONSTRUCT)) {
      const b = branches.find(x => x.section === section)
      const source = b ? storedSpec(b.spec) : draft
      const same = spec => t.publishedVersion && sectionChanges(spec, source, section, true).length === 0
      const onSlice = stage !== 'stable' && t.rollout?.[stage]?.spec && same(base)
      const live = onSlice ? { stage, version: t.rollout[stage].version } : same(stable) ? { stage: 'stable', version: t.publishedVersion } : null
      sections[section] = {
        changes: (t.publishedVersion ? sectionChanges(base, applySection(base, source, section), section, true) : sectionChanges({}, source, section, false)).length,
        live,
        branch: b ? { id: b.id, status: b.status, releaseVersion: b.releaseVersion ?? null, revision: sectionRevision(storedSpec(b.spec), section) } : null,
      }
    }
    return sections
  }

  const api = router([
    ['GET', '/me', async ({ user }) => ({ user, authDisabled, hasPassword: await store.hasPassword(user.id), globalRoleLabel: user.globalRole ? findRole('global', user.globalRole)?.label ?? null : null, globalPermissions: permsFor(user) })],
    // Sign out: this session's token stops working now.
    ['POST', '/auth/logout', async ({ user, token }) => {
      if (token) await store.revokeToken(token)
      audit(user, 'auth.logout', null, {})
      return { ok: true }
    }],
    // Change one's own password. The current one is required once a password exists.
    ['POST', '/me/password', async ({ user, body }) => {
      const problem = passwordProblem(body.password)
      if (problem) throw new HttpError(400, problem)
      const cur = await store.passwordHashFor(user.email)
      if (cur?.hash && !await verifyPassword(String(body.current ?? ''), cur.hash)) throw new HttpError(403, 'senha atual incorreta')
      await store.setPasswordHash(user.id, await hashPassword(body.password))
      audit(user, 'user.password.change', null, { userId: user.id })
      return { ok: true }
    }],    ['GET', '/meta', () => ({
      product: { name: PRODUCT.name, home: PRODUCT.home }, language: PRODUCT.language, version: PLATFORM_VERSION,
      llmMode: llm.mode, permissions: PERMISSIONS,
      globalRoles: Object.fromEntries([...Object.entries(GLOBAL_ROLES).map(([k, v]) => [k, v.label]), ...customRoles().filter(r => r.scope === 'global').map(r => [r.id, r.label])]),
      tenantRoles: Object.fromEntries([...Object.entries(TENANT_ROLES).map(([k, v]) => [k, { label: v.label, grants: v.grants }]), ...customRoles().filter(r => r.scope === 'tenant').map(r => [r.id, { label: r.label, grants: r.grants, custom: true }])]),
      models: effectivePolicy(store.getSetting('global_policy', {}), {}).allowedModels,
      pricing: runtime.pricing(),
      providers: llm.catalog ? publicCatalog(llm.catalog) : { tiers: {}, providers: [] },
      edition: registry.edition ? editionSummary(registry.edition, store) : null,
    })],

    // ── cross-client overview ─────────────────────────────────────────────
    ['GET', '/tenants', async ({ user }) => {
      const all = store.listTenants()
      const ids = new Set(visibleTenantIds(user, all.map(t => t.id)))
      const pending = await store.pendingReviews()
      return Promise.all(all.filter(t => ids.has(t.id)).map(async t => ({
        id: t.id, slug: t.slug, name: t.name, status: t.status, publishedVersion: t.publishedVersion,
        rollout: rolloutView(t), pendingReviews: pending.get(t.id) ?? 0,
        agents: (t.draft.agents ?? []).length, usage: await store.usage(t.id), budget: registry.policyFor(t).monthlyBudgetUsd,
        role: user.memberships[t.id] ?? null, theme: { accent: t.draft.theme?.accent, title: t.draft.theme?.title },
      })))
    }],
    ['POST', '/tenants', async ({ user, body }) => {
      need(user, 'tenant.create')
      const slug = String(body.slug ?? '').trim()
      if (store.getTenantBySlug(slug)) throw new HttpError(409, `já existe um cliente com o identificador ${slug}`)
      if (body.ownerEmail && !EMAIL.test(String(body.ownerEmail).trim())) throw new HttpError(400, 'e-mail do dono inválido')
      const spec = body.spec ?? { name: body.name, language: PRODUCT.language, persona: '', agents: [{ slug: 'atendimento', name: 'Atendimento', description: 'Dúvidas gerais', instructions: 'Responda com base na base de conhecimento.', tools: [KNOWLEDGE_TOOL] }], theme: { title: body.name } }
      // A brand import may bring the site's own text as the first knowledge document.
      const knowledge = (Array.isArray(body.knowledge) ? body.knowledge : []).slice(0, 3)
        .filter(d => d && typeof d.title === 'string' && typeof d.text === 'string')
        .map(d => ({ title: d.title.slice(0, 200), text: d.text.slice(0, 40_000) }))
      const { tenant } = await blueprintOr400(() => importBlueprint(store, registry, { slug, spec: { ...spec, name: body.name ?? spec.name }, knowledge }, { actor: `user:${user.email}`, publish: false, knowledge: kbService }))
      await store.setTenantPlugin(tenant.id, 'knowledge', { enabled: true, settings: {} })
      if (body.ownerEmail) {
        // ensureUser, never upsert: naming an existing user as owner must not touch their global role or name.
        const { id } = await store.ensureUser({ email: body.ownerEmail, name: body.ownerName })
        await store.setMembership(id, tenant.id, 'owner')
      }
      return await tenantView(store.getTenant(tenant.id), user)
    }],
    // Brand import: read a public site and propose theme + persona + a knowledge doc. Nothing is saved here.
    ['POST', '/brand/extract', async ({ user, body }) => {
      const tid = body.tenantId ? tenantOr404(body.tenantId).id : undefined
      if (!can(user, 'tenant.create') && !(tid && can(user, 'theme.edit', tid))) throw new HttpError(403, 'sem permissão: tenant.create ou theme.edit')
      const url = String(body.url ?? '').trim()
      if (!url || url.length > 500) throw new HttpError(400, 'informe o endereço do site')
      try {
        const brand = await extractBrand(url, { policy: effectivePolicy(store.getSetting('global_policy', {}), {}) })
        audit(user, 'brand.extract', tid ?? null, { url: brand.url })
        return brand
      } catch (e) {
        throw new HttpError(422, `não foi possível ler o site: ${String(e?.message ?? e).replace(/^egress bloqueado: /, '').slice(0, 300)}`)
      }
    }],
    // The e-mails as they would leave with this theme. Nothing is saved or sent.
    ['POST', '/tenants/:id/email-preview', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'theme.edit', t.id)
      if (!Object.hasOwn(EMAIL_TEMPLATES, body.template ?? '')) throw new HttpError(400, 'modelo de e-mail desconhecido')
      const spec = { ...storedSpec(t.draft), theme: body.theme ?? t.draft.theme ?? {} }
      const problems = validateSpec(spec)
      if (problems.length) throw new HttpError(400, problems.join('; ').slice(0, 500))
      return { ...renderEmail({ spec, slug: t.slug, publicUrl, preview: true }, body.template, sampleEmail(body.template)), templates: EMAIL_TEMPLATES, limits: EMAIL_LIMITS }
    }],
    ['POST', '/tenants/import', async ({ user, body }) => {
      need(user, 'tenant.create')
      const r = await blueprintOr400(() => importBlueprint(store, registry, body.yaml ?? body.raw, { actor: `user:${user.email}`, knowledge }))
      runtime.invalidate(r.tenant.id)
      return { ...await tenantView(r.tenant, user), created: r.created, docs: r.docs, pendingVersion: r.pendingVersion }
    }],
    ['GET', '/tenants/:id', async ({ user, params }) => { const t = tenantOr404(params.id); need(user, 'tenant.read', t.id); return await tenantView(t, user) }],
    ['DELETE', '/tenants/:id', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.delete', t.id)
      runtime.invalidate(t.id)
      // Postgres knowledge first: if it fails, the client still exists and the delete can be retried.
      await knowledge.deleteTenant(t.id)
      await store.deleteTenant(t.id)
      // LGPD: the client's telemetry content goes too; headers stay so the chain still verifies.
      await telemetry.eraseTenant(t.id).catch(e => ctx.logger?.warn?.('press: telemetry erase for %s failed: %s', t.slug, e?.message ?? e))
      audit(user, 'tenant.delete', null, { slug: t.slug })
      return { ok: true }
    }],
    ['GET', '/tenants/:id/export', async ({ user, params }) => { const t = tenantOr404(params.id); need(user, 'tenant.read', t.id); return { yaml: await exportBlueprint(store, registry, t.id, { knowledge }) } }],
    ['PUT', '/tenants/:id/draft', async ({ user, params, body }) => writeDraft(user, tenantOr404(params.id), body.spec, { baseRevision: body.baseRevision, detail: body.note ? { note: text(body.note, 300) } : {} })],
    /** Bring a past version back into the draft: the whole spec, or one agent. Nothing reaches customers until it is sent again. */
    ['POST', '/tenants/:id/draft/restore', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.edit', t.id)
      const version = Number(body.version)
      const old = await store.getVersion(t.id, version)
      if (!old) throw new HttpError(404, 'versão não encontrada')
      let next = storedSpec(old)
      const agent = body.agent ? String(body.agent) : undefined
      if (agent) {
        const a = (old.agents ?? []).find(x => x.slug === agent)
        if (!a) throw new HttpError(404, `o agente ${agent} não existe na v${version}`)
        next = structuredClone(storedSpec(t.draft))
        next.agents = next.agents ?? []
        const i = next.agents.findIndex(x => x.slug === agent)
        if (i >= 0) next.agents[i] = a
        else next.agents.push(a)
      }
      return writeDraft(user, t, next, { baseRevision: body.baseRevision, action: 'tenant.draft.restore', detail: { version, ...(agent ? { agent } : {}) } })
    }],
    /** Every agent of the draft next to what customers get today, with 30 days of numbers. */
    ['GET', '/tenants/:id/agents', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const draftSpec = storedSpec(t.draft)
      const stableSpec = storedSpec(t.published ?? {})
      const draft = draftSpec.agents ?? []
      const stable = stableSpec.agents ?? []
      const live = new Set(Object.values(rolloutView(t)).map(r => `v${r.version}`))
      const key = draftKey(t.draft)
      const rows = await store.agentRunStats(t.id)
      const sum = list => list.reduce((a, r) => ({
        runs: a.runs + r.runs, errors: a.errors + r.errors, conversations: a.conversations + r.conversations, cost_usd: a.cost_usd + r.cost_usd,
        latency: a.latency + r.avg_latency_ms * r.runs, last_at: !a.last_at || r.last_at > a.last_at ? r.last_at : a.last_at,
      }), { runs: 0, errors: 0, conversations: 0, cost_usd: 0, latency: 0, last_at: null })
      const stats = (slug, filter) => {
        const s = sum(rows.filter(r => r.agent_slug === slug && filter(r.spec_version)))
        const { latency, ...rest } = s
        return { ...rest, avg_latency_ms: s.runs ? latency / s.runs : null }
      }
      const view = (a, base, kind) => ({
        slug: a.slug, kind, changes: kind === 'changed' ? specDiff(base, a) : [],
        live: stats(a.slug, v => live.has(v)), tested: stats(a.slug, v => v === key),
      })
      const bySlug = new Map(stable.map(a => [a.slug, a]))
      return {
        revision: draftRevision(t), againstVersion: t.publishedVersion,
        // The shared persona and rules shape every agent.
        sharedChanged: t.publishedVersion ? ['persona', 'rules'].filter(k => JSON.stringify(draftSpec[k]) !== JSON.stringify(stableSpec[k])) : [],
        agents: draft.map(a => (bySlug.has(a.slug) ? view(a, bySlug.get(a.slug), sameSpec(a, bySlug.get(a.slug)) ? 'same' : 'changed') : view(a, null, 'new'))),
        removed: stable.filter(a => !draft.some(d => d.slug === a.slug)).map(a => ({ ...view(a, null, 'removed'), agent: a })),
      }
    }],
    /** One agent across versions: what it was, what changed, where it is live. Newest first. */
    ['GET', '/tenants/:id/agents/:slug/history', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const slug = params.slug
      const ro = rolloutView(t)
      const stage = Object.fromEntries(['alpha', 'beta', 'stable'].filter(k => ro[k]).map(k => [ro[k].version, k]))
      const versions = (await store.listVersions(t.id)).slice(0, 60).reverse()
      const out = []
      let prev
      for (const v of versions) {
        const spec = storedSpec(await store.getVersion(t.id, v.version) ?? {})
        const agent = (spec.agents ?? []).find(a => a.slug === slug) ?? null
        const before = prev?.agent ?? null
        const kind = agent && !before ? (prev ? 'added' : 'created') : !agent && before ? 'removed' : agent && !sameSpec(agent, before) ? 'changed' : 'same'
        // The shared persona and rules shape every agent: a change there is a change in behaviour too.
        const shared = prev ? ['persona', 'rules'].filter(k => JSON.stringify(spec[k]) !== JSON.stringify(prev.spec[k])) : []
        if (agent || before) {
          out.push({
            version: v.version, status: v.status, stage: stage[v.version] ?? null, wasStable: !!v.promoted_at, by: v.published_by, at: v.created_at,
            note: v.note, summary: v.summary, kind, shared, agent, changes: kind === 'changed' ? specDiff(before, agent) : [],
          })
        }
        prev = { spec, agent }
      }
      const draftAgent = (storedSpec(t.draft).agents ?? []).find(a => a.slug === slug) ?? null
      const stableAgent = (storedSpec(t.published ?? {}).agents ?? []).find(a => a.slug === slug) ?? null
      return {
        slug, versions: out.reverse(), againstVersion: t.publishedVersion,
        draft: { agent: draftAgent, changes: draftAgent && stableAgent ? specDiff(stableAgent, draftAgent) : [], kind: !draftAgent ? 'removed' : !stableAgent ? 'new' : sameSpec(draftAgent, stableAgent) ? 'same' : 'changed' },
      }
    }],
    // Older clients of the API: "publish" is a submission to the stable track.
    ['POST', '/tenants/:id/publish', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      return submitRelease(user, t, { track: 'stable', note: body.note, summary: body.summary ?? body.note, testing: body.testing })
    }],
    ['GET', '/tenants/:id/versions', async ({ user, params }) => { const t = tenantOr404(params.id); need(user, 'tenant.read', t.id); return await store.listVersions(t.id) }],

    // One branch and one pull request per construct part (agents, rules, theme, channels).
    ['POST', '/tenants/:id/branches', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      const section = assertSection(String(body.section ?? ''))
      need(user, SECTION_PERM[section], t.id)
      const existing = (await store.listBranches(t.id, { active: true })).find(b => b.section === section)
      if (!existing) {
        const base = storedSpec(t.published ?? t.draft)
        const spec = t.publishedVersion ? applySection(structuredClone(base), storedSpec(t.draft), section) : storedSpec(t.draft)
        await store.openBranch(t.id, { section, spec, baseVersion: t.publishedVersion || 0, by: user.email })
        audit(user, 'branch.open', t.id, { section })
      }
      return await tenantView(store.getTenant(t.id), user)
    }],
    ['PUT', '/tenants/:id/branches/:bid', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      const branch = await store.getBranch(t.id, params.bid)
      if (!branch) throw new HttpError(404, 'ramo não encontrado')
      if (branch.status !== 'open') throw new HttpError(409, branch.status === 'review' ? `${CONSTRUCT[branch.section].label} está em revisão` : 'este ramo não está aberto')
      need(user, SECTION_PERM[branch.section], t.id)
      if (!body.spec || typeof body.spec !== 'object' || Array.isArray(body.spec)) throw new HttpError(400, 'spec inválido')
      const problems = validateSpec(body.spec)
      if (problems.length) throw new HttpError(422, problems.join('; '))
      const current = storedSpec(t.draft)
      const nextDraft = applySection(structuredClone(current), storedSpec(body.spec), branch.section)
      const capacity = agentCapacityProblem(registry.edition, store, t.id, nextDraft)
      if (capacity) throw new HttpError(402, capacity)
      const rev = sectionRevision(storedSpec(branch.spec), branch.section)
      if (body.baseRevision && body.baseRevision !== rev) throw new HttpError(409, 'este ramo mudou em outra aba. Recarregue antes de salvar.')
      const changed = CONSTRUCT[branch.section].keys.filter(k => JSON.stringify(current[k]) !== JSON.stringify(nextDraft[k]))
      if (!changed.length) return { changed, ...await tenantView(t, user) }
      const branchSpec = t.publishedVersion ? applySection(structuredClone(storedSpec(t.published)), nextDraft, branch.section) : nextDraft
      if (!await store.writeBranch(t.id, branch.id, { spec: branchSpec, draft: nextDraft, name: nextDraft.name ?? t.name })) throw new HttpError(409, 'este ramo não está aberto')
      await audit(user, 'branch.update', t.id, { section: branch.section, ...(text(body.note, 300) ? { note: text(body.note, 300) } : {}) })
      return { changed, ...await tenantView(store.getTenant(t.id), user) }
    }],
    ['POST', '/tenants/:id/branches/:bid/discard', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      const branch = await store.getBranch(t.id, params.bid)
      if (!branch) throw new HttpError(404, 'ramo não encontrado')
      if (branch.status !== 'open') throw new HttpError(409, 'este ramo não está aberto')
      need(user, SECTION_PERM[branch.section], t.id)
      if (!t.publishedVersion) throw new HttpError(409, 'a primeira versão ainda é o cliente inteiro: publique ou continue editando')
      const draft = applySection(structuredClone(storedSpec(t.draft)), storedSpec(t.published), branch.section)
      if (!await store.discardBranch(t.id, branch.id, { draft, name: draft.name ?? t.name })) throw new HttpError(409, 'este ramo não está aberto')
      audit(user, 'branch.discard', t.id, { section: branch.section })
      return await tenantView(store.getTenant(t.id), user)
    }],
    ['POST', '/tenants/:id/branches/restore', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      const version = Number(body.version)
      const stored = await store.getVersion(t.id, version)
      if (!stored) throw new HttpError(404, 'versão não encontrada')
      const from = storedSpec(stored)
      const published = storedSpec(t.published ?? {})
      const active = await store.listBranches(t.id, { active: true })
      const touched = Object.keys(CONSTRUCT).filter(section => sectionChanges(published, from, section, !!t.publishedVersion).length)
      if (!touched.length) return { sections: [], ...await tenantView(t, user) }
      for (const section of touched) {
        if (active.find(b => b.section === section && b.status === 'review')) throw new HttpError(409, `${CONSTRUCT[section].label} está em revisão`)
        need(user, SECTION_PERM[section], t.id)
      }
      let draft = structuredClone(storedSpec(t.draft))
      for (const section of touched) draft = applySection(draft, from, section)
      const capacity = agentCapacityProblem(registry.edition, store, t.id, draft)
      if (capacity) throw new HttpError(402, capacity)
      for (const section of touched) {
        const spec = t.publishedVersion ? applySection(structuredClone(published), from, section) : draft
        const open = active.find(b => b.section === section && b.status === 'open')
        if (open) {
          if (!await store.writeBranch(t.id, open.id, { spec, draft, name: draft.name ?? t.name })) throw new HttpError(409, `${CONSTRUCT[section].label} não está aberto`)
        } else await store.openBranch(t.id, { section, spec, baseVersion: t.publishedVersion || 0, by: user.email })
      }
      await store.updateDraft(t.id, draft)
      audit(user, 'branch.restore', t.id, { version, sections: touched })
      return { sections: touched, ...await tenantView(store.getTenant(t.id), user) }
    }],
    ['GET', '/tenants/:id/sections/:section/preview', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const section = assertSection(params.section)
      const { changes, firstRelease } = await previewSection(t, section)
      return { section, changes, firstRelease, suggestedSummary: describeDiff(changes), policy: releasePolicy(t) }
    }],
    ['POST', '/tenants/:id/sections/:section/publish', async ({ user, params, body }) => publishSection(user, tenantOr404(params.id), params.section, body ?? {})],
    // A cut: one version with the picked parts. `sections=all` (or nothing) = every part with changes.
    ['GET', '/tenants/:id/cut/preview', async ({ user, params, query }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const ready = await changedSections(t)
      const raw = String(query.get('sections') || 'all')
      const picked = raw === 'all' || !t.publishedVersion ? ready : parseSections(raw)
      const { parts, changes, firstRelease } = await previewCut(t, Object.keys(CONSTRUCT))
      const versions = await store.listVersions(t.id)
      const pendingOf = k => versions.find(v => v.status === 'pending' && parseSections(v.section).includes(k))?.version ?? null
      const pickedChanges = firstRelease ? changes : sectionsChanges(servingSpec(t, releasePolicy(t).track), (await previewCut(t, picked)).merged, picked, true)
      return {
        firstRelease, policy: releasePolicy(t), against: t.publishedVersion,
        nextVersion: Math.max(0, ...versions.map(v => v.version)) + 1,
        parts: Object.fromEntries(Object.keys(CONSTRUCT).map(k => [k, {
          label: CONSTRUCT[k].label, changes: parts[k].changes, ready: ready.includes(k), picked: picked.includes(k),
          review: parts[k].branch?.status === 'review' ? (parts[k].branch.releaseVersion ?? pendingOf(k)) : null,
          since: parts[k].branch?.createdAt ?? null, by: parts[k].branch?.by ?? null,
        }])),
        picked, changes: pickedChanges, suggestedSummary: describeDiff(pickedChanges),
      }
    }],
    ['POST', '/tenants/:id/cut', async ({ user, params, body }) => {
      const want = body?.sections === undefined || body.sections === 'all' ? 'all' : body.sections
      return publishCut(user, tenantOr404(params.id), want, body ?? {})
    }],

    // releases: submit → review → rollout (alpha / beta / stable)
    ['GET', '/tenants/:id/releases', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const [versions, stats] = await Promise.all([store.listVersions(t.id), store.runStats(t.id)])
      return { versions, rollout: rolloutView(t), stats: Object.fromEntries(stats.map(s => [s.spec_version, s])), policy: releasePolicy(t) }
    }],
    ['GET', '/tenants/:id/releases/preview', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const changes = specDiff(storedSpec(t.published ?? {}), storedSpec(t.draft))
      // Notes left on each save since the last submission, oldest first: the commit messages of this version.
      const notes = []
      for (const a of await store.listAudit(t.id, 300)) {
        if (a.action === 'release.submit') break
        if (DRAFT_ACTIONS.includes(a.action) && (a.detail.note || a.detail.version)) notes.unshift({ at: a.at, by: a.actor.replace(/^user:/, ''), note: a.detail.note ?? `${a.detail.agent ? `agente ${a.detail.agent}` : 'rascunho inteiro'} restaurado da v${a.detail.version}` })
      }
      const suggestedSummary = [describeDiff(changes), notes.length ? `\nNotas das edições:\n${notes.map(n => `- ${n.note} (${n.by})`).join('\n')}` : ''].join('')
      return { against: t.publishedVersion, changes, notes, suggestedSummary, evidence: await draftEvidence(t), policy: releasePolicy(t), firstRelease: !t.publishedVersion }
    }],
    ['POST', '/tenants/:id/releases', async ({ user, params, body }) => submitRelease(user, tenantOr404(params.id), body)],
    ['GET', '/tenants/:id/releases/:v', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const r = await store.getRelease(t.id, Number(params.v))
      if (!r) throw new HttpError(404, 'versão não encontrada')
      const { spec, ...rest } = r
      // Against what customers get today. A part compares only itself, so another
      // part that merged in the meantime does not show up as a revert.
      const published = storedSpec(t.published ?? {})
      const snap = storedSpec(spec)
      const parts = parseSections(r.section)
      const before = parts.length && t.publishedVersion ? servingSpec(t, r.track === 'alpha' || r.track === 'beta' ? r.track : 'stable') : published
      const changes = parts.length && t.publishedVersion ? sectionsChanges(before, snap, parts, true) : specDiff(published, snap)
      return { ...rest, sections: parts, changes, against: t.publishedVersion, baseMoved: r.base_version !== t.publishedVersion, selfReview: r.published_by === user.email }
    }],
    ['POST', '/tenants/:id/releases/:v/review', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.release.approve', t.id)
      const r = await store.getRelease(t.id, Number(params.v))
      if (!r) throw new HttpError(404, 'versão não encontrada')
      if (r.status !== 'pending') throw new HttpError(409, `v${r.version} não está aguardando revisão (${r.status})`)
      const note = text(body.note, 2000)
      if (body.decision === 'reject') {
        if (note.length < 5) throw new HttpError(422, 'diga ao autor por que a versão foi recusada')
        if (!await store.reviewRelease(t.id, r.version, { status: 'rejected', by: user.email, note })) throw new HttpError(409, 'a revisão já foi encerrada')
        await settleBranches(t.id, r.version, 'open')
        audit(user, 'release.reject', t.id, { version: r.version, note })
        return { version: r.version, status: 'rejected' }
      }
      if (body.decision !== 'approve') throw new HttpError(400, 'decision: approve ou reject')
      if (r.published_by === user.email && !releasePolicy(t).allowSelfApproval) throw new HttpError(403, 'quem enviou a versão não pode aprová-la: peça a outro aprovador')
      // Default: deliver where the author asked. `rollout: null` approves without delivering.
      const target = body.rollout === undefined ? { track: r.track, percent: r.percent } : body.rollout
      if (target?.track && !STAGES.includes(String(target.track))) throw new HttpError(400, 'trilho inválido: stable, beta ou alpha')
      const next = target?.track ? placeIn(currentRollout(t), String(target.track), r.version, target.track === 'stable' ? null : Number(target.percent)) : undefined
      if (next) await applyRollout(user, t, next, {}, { assume: r.version, check: true })
      // Rebase this part onto the spec served where it is GOING (the approver may
      // pick another track than the author asked): rebasing onto beta and then
      // serving as stable would ship beta's other, unpromoted parts to everyone.
      // The new snapshot is written in the same guarded update as the approval.
      let rebased
      if (parseSections(r.section).length && t.publishedVersion) {
        const dest = String(target?.track ?? r.track)
        const stage = dest === 'alpha' || dest === 'beta' ? dest : 'stable'
        const snap = storedSpec(r.spec)
        const spec = applySections(servingSpec(t, stage), parseSections(r.section), () => snap)
        if (!sameSpec(spec, storedSpec(r.spec))) rebased = spec
      }
      if (!await store.reviewRelease(t.id, r.version, { status: 'approved', by: user.email, note: note || null, spec: rebased })) throw new HttpError(409, 'a revisão já foi encerrada')
      await settleBranches(t.id, r.version, 'merged')
      audit(user, 'release.approve', t.id, { version: r.version, note: note || undefined })
      const rollout = next ? await applyRollout(user, store.getTenant(t.id), next, { version: r.version, via: 'review' }) : undefined
      return { version: r.version, status: 'approved', rollout }
    }],
    ['POST', '/tenants/:id/releases/:v/withdraw', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.publish', t.id)
      const r = await store.getRelease(t.id, Number(params.v))
      if (!r) throw new HttpError(404, 'versão não encontrada')
      if (r.published_by !== user.email && !can(user, 'tenant.release.approve', t.id)) throw new HttpError(403, 'só o autor ou um aprovador retira uma versão')
      if (!await store.reviewRelease(t.id, r.version, { status: 'withdrawn', by: user.email, note: 'retirada' })) throw new HttpError(409, `v${r.version} não está aguardando revisão`)
      await settleBranches(t.id, r.version, 'open')
      audit(user, 'release.withdraw', t.id, { version: r.version })
      return { version: r.version, status: 'withdrawn' }
    }],
    /** Move the audience. Body: any of { stable: n, alpha: { version, percent } | null, beta: … | null }. */
    ['PUT', '/tenants/:id/rollout', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      const cur = currentRollout(t)
      const next = { stable: body.stable === undefined ? cur.stable : Number(body.stable) }
      for (const k of TRACKS) {
        next[k] = trackInput(body[k]) === undefined ? cur[k] : trackInput(body[k])
        // Promotion: the new stable leaves the canary track it was on.
        if (body.stable !== undefined && body[k] === undefined && next[k]?.version === next.stable) next[k] = null
      }
      return { rollout: await applyRollout(user, t, next, { via: 'rollout' }) }
    }],
    /** Back to a version that was approved: it becomes stable again. The draft is left alone. */
    ['POST', '/tenants/:id/rollback', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      const version = Number(body.version)
      if (!await store.getVersion(t.id, version)) throw new HttpError(404, 'versão não encontrada')
      const rollout = await applyRollout(user, t, placeIn(currentRollout(t), 'stable', version), { via: 'rollback' })
      audit(user, 'tenant.rollback', t.id, { from: t.publishedVersion, to: version })
      return { version, rollout }
    }],
    ['POST', '/tenants/:id/status', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.edit', t.id)
      if (!['active', 'paused'].includes(body.status)) throw new HttpError(400, 'status inválido')
      await store.setTenantStatus(t.id, body.status)
      runtime.invalidate(t.id)
      audit(user, `tenant.${body.status}`, t.id, {})
      return { ok: true }
    }],
    ['PUT', '/tenants/:id/policy', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'policy.local.edit', t.id)
      const problems = validateLocalPolicy(store.getSetting('global_policy', {}), body.policy ?? {})
      if (problems.length) throw new HttpError(422, problems.join('; '))
      await store.setTenantPolicy(t.id, body.policy ?? {})
      runtime.invalidate(t.id)
      audit(user, 'policy.local.update', t.id, body.policy)
      return await tenantView(store.getTenant(t.id), user)
    }],
    ['PUT', '/tenants/:id/plugins/:pid', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      // The answer is the client's whole view: an empty change is still a read.
      need(user, 'tenant.read', t.id)
      const def = registry.get(params.pid)
      if (!def) throw new HttpError(404, 'plugin não instalado')
      const policy = registry.policyFor(t)
      const mode = registry.networkMode(def.id)
      if (mode === 'blocked' || def.scope === 'network') throw new HttpError(403, 'plugin bloqueado pela rede')
      const row = store.getTenantPlugin(t.id, def.id)
      const cur = { enabled: registry.isEnabled(t, def.id, policy), settings: row?.settings ?? {} }
      if (body.enabled !== undefined && body.enabled !== cur.enabled) {
        need(user, 'plugins.toggle', t.id)
        if (mode === 'required') throw new HttpError(403, 'plugin obrigatório pela rede: não pode ser desligado neste cliente')
        if (policy.lockedPlugins.includes(def.id) && user.memberships[t.id] !== 'owner' && !user.globalRole) throw new HttpError(403, 'plugin travado pelo dono do cliente')
        if (body.enabled && policy.deniedPlugins.includes(def.id)) throw new HttpError(403, 'plugin bloqueado pela política')
        // Plugins are not versioned, but turning one on hands its tools to every agent
        // without an explicit tool list, at once. Under review that widens behaviour, so
        // it needs an approver, like widening a rollout. Turning off narrows: never waits.
        if (body.enabled && pluginAddsTools(def) && releasePolicy(t).requireReview && !can(user, 'tenant.release.approve', t.id)) {
          throw new HttpError(403, 'este cliente exige aprovação: ligar um plugin dá novas ferramentas aos agentes na hora, então precisa de um aprovador (tenant.release.approve). Desligar não precisa.')
        }
      }
      let settings = cur.settings
      if (body.settings) {
        need(user, 'plugins.configure', t.id)
        settings = { ...cur.settings }
        const locked = registry.lockedSettings(def.id)
        for (const f of def.settings ?? []) {
          if (f.scope === 'global' || f.managed || !(f.key in body.settings)) continue
          if (locked.includes(f.key)) throw new HttpError(403, `"${f.label}" é definido pela rede e não pode ser alterado neste cliente`)
          const v = body.settings[f.key]
          if (f.type === 'secret' && v === '••••••') continue
          settings[f.key] = coerceSetting(f, v)
        }
      }
      if (body.enabled === undefined && !body.settings) return await tenantView(t, user)
      await store.setTenantPlugin(t.id, def.id, { enabled: body.enabled ?? cur.enabled, settings })
      runtime.invalidate(t.id)
      audit(user, 'plugin.update', t.id, { plugin: def.id, enabled: body.enabled, settings: body.settings ? Object.keys(body.settings) : undefined })
      return await tenantView(store.getTenant(t.id), user)
    }],

    // knowledge: collections, documents, imports, search, connectors, the assistant
    ['GET', '/tenants/:id/knowledge/status', async ({ user, params }) => { const t = tenantOr404(params.id); need(user, 'tenant.read', t.id); return kb(async () => ({ ...await knowledge.status(t), uploadTypes: UPLOAD_TYPES, assistant: !!assistant })) }],
    ['GET', '/tenants/:id/knowledge/collections', async ({ user, params }) => { const t = tenantOr404(params.id); need(user, 'tenant.read', t.id); return kb(() => knowledge.listCollections(t.id)) }],
    ['POST', '/tenants/:id/knowledge/collections', async ({ user, params, body }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'knowledge.edit', t.id)
      const col = await knowledge.saveCollection(t.id, { slug: body.slug, name: body.name, description: body.description, chunkSize: body.chunkSize, chunkOverlap: body.chunkOverlap })
      audit(user, 'knowledge.collection.save', t.id, { slug: col.slug })
      return col
    })],
    ['DELETE', '/tenants/:id/knowledge/collections/:cid', async ({ user, params }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'knowledge.edit', t.id)
      const col = await knowledge.deleteCollection(t.id, params.cid)
      audit(user, 'knowledge.collection.delete', t.id, { slug: col.slug, docs: col.docs })
      return { ok: true }
    })],
    ['GET', '/tenants/:id/knowledge/search', async ({ user, params, query }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const sources = (query.get('sources') ?? '').split(',').map(x => x.trim()).filter(Boolean)
      const r = await knowledge.search(t, query.get('q') ?? '', { k: Number(query.get('k')) || 6, sources: sources.length ? sources : undefined })
      return r
    })],
    ['POST', '/tenants/:id/knowledge/search', async ({ user, params, body }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      return knowledge.search(t, String(body.q ?? ''), { k: Number(body.k) || 6, sources: Array.isArray(body.sources) && body.sources.length ? body.sources.map(String) : undefined })
    })],
    ['POST', '/tenants/:id/knowledge/import-url', async ({ user, params, body, req }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'knowledge.edit', t.id)
      limit(readsByIp, `import:${clientIp(req, L.trustProxy)}`)
      const r = await knowledge.importUrl(t.id, { collection: body.collection || undefined, url: body.url, maxPages: Number(body.maxPages) || 1 }, { policy: registry.policyFor(t) })
      audit(user, 'knowledge.import_url', t.id, { url: String(body.url).slice(0, 300), pages: r.saved.length })
      return r
    })],
    ['POST', '/tenants/:id/knowledge/upload', async ({ user, params, body }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'knowledge.edit', t.id)
      const r = await knowledge.importFile(t.id, { collection: body.collection || undefined, filename: body.filename, content: body.content, encoding: body.encoding })
      audit(user, 'knowledge.upload', t.id, { id: r.id, filename: String(body.filename ?? '').slice(0, 200) })
      return r
    })],
    ['POST', '/tenants/:id/knowledge/reindex', async ({ user, params, body }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'knowledge.edit', t.id)
      const r = await knowledge.reindex(t.id, { force: body.force === true })
      audit(user, 'knowledge.reindex', t.id, r)
      return r
    })],
    // Retrieval evals (retrieval.js): labels are checked for chunk drift before anything is scored.
    ['GET', '/tenants/:id/knowledge/corpus', async ({ user, params, query }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const collections = (query.get('collections') ?? '').split(',').map(x => x.trim()).filter(Boolean)
      return knowledge.corpus(t.id, { collections: collections.length ? collections : undefined })
    })],
    ['POST', '/tenants/:id/knowledge/retrieval/check', async ({ user, params, body }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const judgments = typeof body.judgments === 'string' ? readJudgments(body.judgments) : Array.isArray(body.judgments) ? body.judgments : null
      if (!judgments) throw new HttpError(400, 'judgments: texto JSONL ou lista')
      const strings = v => Array.isArray(v) ? v.map(String).slice(0, 50) : undefined
      return knowledge.checkRetrieval(t, {
        judgments, sources: strings(body.sources), collections: strings(body.collections), score: body.score !== false,
        k: Math.min(Math.max(1, Number(body.k) | 0 || 5), 10), gates: strings(body.gates) ?? [], baseline: body.baseline && typeof body.baseline === 'object' ? body.baseline : undefined,
        fix: body.fix === true, maxDrift: Math.min(Math.max(0, Number(body.maxDrift) || 0), 1),
      })
    })],
    ['POST', '/tenants/:id/knowledge/retrieval/candidates', async ({ user, params, body }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      if (!Array.isArray(body.queries) || !body.queries.length) throw new HttpError(400, 'queries: lista de { id?, query, stratum? }')
      const queries = body.queries.slice(0, 500).map(q => typeof q === 'string' ? { query: q } : { id: q?.id, query: String(q?.query ?? '').slice(0, 1000), stratum: q?.stratum })
      const judgments = await knowledge.labelCandidates(t, queries, { k: Math.min(Math.max(1, Number(body.k) | 0 || 5), 10), sources: Array.isArray(body.sources) ? body.sources.map(String) : undefined })
      return { judgments, jsonl: writeJudgments(judgments) }
    })],
    ['GET', '/tenants/:id/knowledge', async ({ user, params, query }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const ref = query.get('collection')
      const col = ref ? await knowledge.getCollection(t.id, ref) : undefined
      if (ref && !col) throw new HttpError(404, 'coleção não encontrada')
      return knowledge.listDocs(t.id, { collectionId: col?.id })
    })],
    ['GET', '/tenants/:id/knowledge/:doc', async ({ user, params }) => kb(async () => { const t = tenantOr404(params.id); need(user, 'tenant.read', t.id); const d = await knowledge.getDoc(t.id, params.doc); if (!d) throw new HttpError(404, 'documento não encontrado'); return d })],
    ['POST', '/tenants/:id/knowledge', async ({ user, params, body }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'knowledge.edit', t.id)
      if (!body.title || !body.text) throw new HttpError(400, 'título e texto são obrigatórios')
      const r = await knowledge.saveDoc(t.id, { collection: body.collection || undefined, title: body.title, text: body.text, tags: body.tags ?? [], url: body.url ?? null, source: body.url ? 'url' : 'manual' })
      audit(user, 'knowledge.create', t.id, { id: r.id, title: body.title })
      return r
    })],
    ['PUT', '/tenants/:id/knowledge/:doc', async ({ user, params, body }) => kb(async () => {
      const t = tenantOr404(params.id)
      need(user, 'knowledge.edit', t.id)
      const cur = await knowledge.getDoc(t.id, params.doc)
      if (!cur) throw new HttpError(404, 'documento não encontrado')
      await knowledge.saveDoc(t.id, { id: cur.id, collection: body.collection || cur.collectionId, title: body.title, text: body.text, tags: body.tags ?? cur.tags ?? [], url: cur.url, source: cur.source })
      audit(user, 'knowledge.update', t.id, { id: params.doc })
      return { ok: true }
    })],
    ['DELETE', '/tenants/:id/knowledge/:doc', async ({ user, params }) => kb(async () => { const t = tenantOr404(params.id); need(user, 'knowledge.edit', t.id); await knowledge.deleteDoc(t.id, params.doc); audit(user, 'knowledge.delete', t.id, { id: params.doc }); return { ok: true } })],

    // the knowledge assistant (SSE): builds the RAG with the operator
    ['POST', '/tenants/:id/assistant', async ({ user, params, body, res }) => {
      const t = tenantOr404(params.id)
      need(user, 'knowledge.edit', t.id)
      if (!assistant) throw new HttpError(503, 'assistente indisponível nesta instalação')
      const text = String(body.text ?? '').slice(0, 8000)
      if (!text.trim()) throw new HttpError(400, 'mensagem vazia')
      const release = acquireTurn(t.id)
      try {
        const emit = sse(res)
        await assistant.run({ tenant: t, user, text, thread: String(body.thread ?? 'default'), onEvent: emit })
        emit.close()
      } finally { release() }
      return undefined
    }],
    ['POST', '/tenants/:id/assistant/reset', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'knowledge.edit', t.id)
      await assistant?.reset(t, user, String(body.thread ?? 'default'))
      return { ok: true }
    }],

    // inbox, runs, leads
    ['GET', '/tenants/:id/conversations', async ({ user, params }) => { const t = tenantOr404(params.id); need(user, 'inbox.read', t.id); return await store.listConversations(t.id, 200) }],
    ['GET', '/tenants/:id/conversations/:cid', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'inbox.read', t.id)
      const c = await store.getConversation(t.id, params.cid)
      if (!c) throw new HttpError(404, 'conversa não encontrada')
      return { conversation: c, messages: await store.listMessages(t.id, c.id) }
    }],
    ['POST', '/tenants/:id/conversations/:cid/reply', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'inbox.reply', t.id)
      const c = await store.getConversation(t.id, params.cid)
      if (!c) throw new HttpError(404, 'conversa não encontrada')
      const text = String(body.text ?? '').trim().slice(0, 4000)
      if (!text) throw new HttpError(400, 'mensagem vazia')
      await store.addMessage(t.id, c.id, 'human', text, null)
      // Web visitors read human replies through /history; a push channel records its own outbox row.
      const channel = channels.get(c.channel)
      try { await channel?.sendHuman?.({ tenant: t, conversation: c, text, user: { name: user.name, email: user.email } }) } catch (e) {
        ctx.logger?.warn?.('press: %s delivery failed: %s', c.channel, e?.message ?? e)
        throw new HttpError(502, `mensagem salva, mas a entrega pelo canal ${c.channel} falhou`)
      }
      audit(user, 'inbox.reply', t.id, { conversationId: c.id })
      return { ok: true }
    }],
    ['POST', '/tenants/:id/conversations/:cid/status', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'inbox.reply', t.id)
      if (!['bot', 'human', 'closed'].includes(body.status)) throw new HttpError(400, 'status inválido')
      const conv = await store.getConversation(t.id, params.cid)
      if (!conv) throw new HttpError(404, 'conversa não encontrada')
      await store.setConversation(t.id, params.cid, { status: body.status })
      await channels.get(conv.channel)?.onStatus?.({ tenant: t, conversation: conv, status: body.status, user: { name: user.name, email: user.email } })
      audit(user, 'inbox.status', t.id, { conversationId: params.cid, status: body.status })
      return { ok: true }
    }],
    ['GET', '/tenants/:id/runs', async ({ user, params }) => { const t = tenantOr404(params.id); need(user, 'runs.read', t.id); return await store.listRuns(t.id) }],
    ['GET', '/tenants/:id/leads', async ({ user, params }) => { const t = tenantOr404(params.id); need(user, 'leads.read', t.id); return await store.listLeads(t.id) }],
    ['GET', '/tenants/:id/leads/removed', async ({ user, params }) => { const t = tenantOr404(params.id); need(user, 'leads.read', t.id); return await store.listLeads(t.id, { removed: true }) }],
    // One contact or one slice of a list. Storing never writes to anyone: /leads/contact does.
    ['POST', '/tenants/:id/leads', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'leads.write', t.id)
      if (!Array.isArray(body.leads) || !body.leads.length) throw new HttpError(400, 'nenhum lead enviado')
      if (body.leads.length > 100) throw new HttpError(400, 'envie no máximo 100 leads por vez')
      const source = body.source === 'import' ? 'import' : 'manual'
      const out = { ids: [], duplicates: 0, removed: 0, invalid: 0 }
      for (const raw of body.leads) {
        const lead = cleanLead(raw)
        if (!lead) { out.invalid++; continue }
        const same = await store.sameContact(t.id, lead)
        if (same.some(r => r.removed_at)) { out.removed++; continue }
        if (same.length) { out.duplicates++; continue }
        out.ids.push((await store.addLead(t.id, { ...lead, source })).id)
      }
      if (out.ids.length) audit(user, 'lead.add', t.id, { source, count: out.ids.length })
      return out
    }],
    ['POST', '/tenants/:id/leads/contact', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'leads.write', t.id); need(user, 'kanban.write', t.id)
      const off = registry.leadsBlockedBy(t)
      if (off) throw new HttpError(409, off.length ? `ligue para o agente entrar em contato: ${off.join(', ')}` : 'nenhum plugin desta instalação entra em contato com leads')
      const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(String))]
      if (!ids.length || ids.length > 100 || ids.some(x => !/^\d{1,15}$/.test(x))) throw new HttpError(400, 'envie de 1 a 100 leads')
      const step = 86_400_000 / clampInt(body.perDay, 20, 1, 200)
      const end = await store.leadQueueEnd(t.id)
      // A list enters the board spaced out, after whoever already waits: a burst of cold e-mail burns the sender's domain.
      let at = end && end > utcStamp() ? Date.parse(`${end.replace(' ', 'T')}Z`) + step : Date.now()
      const out = { started: 0, skipped: 0 }
      for (const id of ids) {
        const lead = await store.getLead(t.id, id)
        if (!lead?.email || lead.removed_at || await store.getCardByLead(t.id, id)) { out.skipped++; continue }
        await registry.notifyLead({ tenant: t, lead })
        const card = await store.getCardByLead(t.id, id)
        if (!card) { out.skipped++; continue }
        if (at > Date.now()) await store.delayCard(t.id, card.id, utcStamp(at))
        at += step
        out.started++
      }
      audit(user, 'lead.contact', t.id, { count: out.started })
      return out
    }],
    ['POST', '/tenants/:id/leads/:leadId/remove', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'leads.write', t.id)
      const lead = /^\d{1,15}$/.test(params.leadId) && await store.removeLead(t.id, params.leadId, { by: user.email, reason: text(body.reason, 200) || null })
      if (!lead) throw new HttpError(404, 'lead não encontrado')
      audit(user, 'lead.remove', t.id, { leadId: lead.id, reason: lead.removed_reason })
      return lead
    }],
    ['POST', '/tenants/:id/leads/:leadId/restore', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'leads.write', t.id)
      const lead = /^\d{1,15}$/.test(params.leadId) && await store.restoreLead(t.id, params.leadId)
      if (!lead) throw new HttpError(404, 'lead não encontrado')
      audit(user, 'lead.restore', t.id, { leadId: lead.id })
      return lead
    }],
    ['GET', '/tenants/:id/cards', async ({ user, params }) => {
      const t = tenantOr404(params.id); need(user, 'kanban.read', t.id); return store.listCards(t.id)
    }],
    ['GET', '/tenants/:id/cards/:cardId', async ({ user, params }) => {
      const t = tenantOr404(params.id); need(user, 'kanban.read', t.id)
      const card = await store.getCard(t.id, params.cardId)
      if (!card) throw new HttpError(404, 'card não encontrado')
      // The task thread is hidden from the inbox; the card is where it is seen.
      const conv = card.conversation_id ? await store.getConversation(t.id, card.conversation_id) : await store.findConversation?.(t.id, 'task', `card:${card.id}`)
      const [events, messages, runs] = await Promise.all([
        store.listCardEvents(t.id, card.id),
        conv ? store.listMessages(t.id, conv.id) : [],
        conv && store.listRunsByConversation ? store.listRunsByConversation(t.id, conv.id) : [],
      ])
      return {
        card, events, conversationId: conv?.id ?? null,
        messages: messages.slice(-60).map(m => ({ role: m.role, text: m.text, agent_slug: m.agent_slug ?? null, created_at: m.created_at })),
        runs: runs.map(r => ({ id: r.id, created_at: r.created_at, agent_slug: r.agent_slug, status: r.status, error: r.error, cost_usd: r.cost_usd, latency_ms: r.latency_ms, tools: r.tools })),
      }
    }],
    ['POST', '/tenants/:id/cards', async ({ user, params, body }) => {
      const t = tenantOr404(params.id); need(user, 'kanban.write', t.id)
      const title = text(body.title, 200)
      if (!title) throw new HttpError(400, 'título obrigatório')
      const known = new Set([...(t.draft?.agents ?? []), ...(t.published?.agents ?? [])].map(a => a.slug))
      const slug = String(body.assigneeSlug ?? '').trim()
      if (!slug || !known.has(slug)) throw new HttpError(400, 'escolha um agente deste cliente')
      const lane = CARD_LANES.has(body.lane) ? body.lane : 'backlog'
      const card = await store.addCard(t.id, {
        title, brief: text(body.brief, 4000), assigneeSlug: slug, source: 'manual',
        maxAttempts: clampInt(body.maxAttempts, 3, 1, 10), retryMinutes: clampInt(body.retryMinutes, 1440, 15, 10080),
        lane, nextRunAt: lane === 'done' || lane === 'failed' ? null : utcStamp(),
      })
      audit(user, 'card.create', t.id, { cardId: card.id, assignee: slug })
      return card
    }],
    ['PUT', '/tenants/:id/cards/:cardId', async ({ user, params, body }) => {
      const t = tenantOr404(params.id); need(user, 'kanban.write', t.id)
      const cur = await store.getCard(t.id, params.cardId)
      if (!cur) throw new HttpError(404, 'card não encontrado')
      if (cur.thread?.blocked === REMOVED && (body.runNow === true || ['backlog', 'waiting'].includes(body.lane))) throw new HttpError(409, 'este lead foi removido da lista; restaure o lead antes de reabrir o card')
      const patch = {}
      if (body.lane !== undefined) {
        if (!CARD_LANES.has(body.lane)) throw new HttpError(400, 'coluna inválida')
        patch.lane = body.lane
        patch.lockedUntil = null
        patch.nextRunAt = body.lane === 'done' || body.lane === 'failed' ? null : utcStamp()
      }
      if (body.assigneeSlug !== undefined) {
        const known = new Set([...(t.draft?.agents ?? []), ...(t.published?.agents ?? [])].map(a => a.slug))
        const slug = String(body.assigneeSlug).trim()
        if (!known.has(slug)) throw new HttpError(400, 'agente inexistente')
        patch.assigneeSlug = slug
      }
      if (body.runNow === true) {
        if (cur.lane === 'doing') throw new HttpError(409, 'o agente já está trabalhando neste card')
        if (cur.lane === 'done' || cur.lane === 'failed') patch.lane = 'waiting'
        patch.nextRunAt = utcStamp()
        patch.lockedUntil = null
        for (const h of registry.cardHooksFor(t)) { const thread = h.runNow?.({ ...cur, thread: patch.thread ?? cur.thread }); if (thread) patch.thread = thread }
      }
      // What else a person may do to a card belongs to the plugin that works it.
      const action = typeof body.action === 'string' ? body.action : undefined
      if (action) {
        const run = registry.cardHooksFor(t).map(h => (Object.hasOwn(h.actions ?? {}, action) ? h.actions[action] : undefined)).find(Boolean)
        if (!run) throw new HttpError(400, 'ação desconhecida para este card')
        if (cur.lane === 'doing') throw new HttpError(409, 'o agente está trabalhando neste card: tente em um minuto')
        patch.thread = run({ ...cur, thread: patch.thread ?? cur.thread }, user)
      }
      if (body.title !== undefined) patch.title = text(body.title, 200)
      if (body.brief !== undefined) patch.brief = text(body.brief, 4000)
      const card = await store.updateCard(t.id, cur.id, patch)
      await store.addCardEvent(t.id, cur.id, action ? action : body.runNow === true ? 'run_now' : 'edit', { lane: patch.lane, assignee: patch.assigneeSlug, by: user.email })
      audit(user, 'card.update', t.id, { cardId: cur.id, lane: patch.lane })
      return card
    }],
    // One-click connections of plugins to external tools (connections.js).
    ['POST', '/tenants/:id/plugins/:pid/connect', async ({ user, params }) => {
      const { t, def } = connectable(user, params)
      return connectionCall(() => startConnection(registry, { tenant: t, def, user, publicUrl: trimSlashes(publicUrl) }))
    }],
    ['POST', '/connections/finish', async ({ user, body }) => {
      const { tenantId, pluginId } = await connectionCall(() => readConnectionState(body.state, user))
      const { t, def } = connectable(user, { id: tenantId, pid: pluginId })
      const { account } = await connectionCall(() => finishConnection(registry, { tenant: t, def, code: body.code, state: body.state, publicUrl: trimSlashes(publicUrl) }))
      runtime.invalidate(t.id)
      audit(user, 'plugin.connect', t.id, { plugin: def.id, account })
      return { slug: t.slug, plugin: def.id, label: def.connection.label, account }
    }],
    ['POST', '/tenants/:id/plugins/:pid/disconnect', async ({ user, params }) => {
      const { t, def } = connectable(user, params)
      await disconnect(registry, { tenant: t, def })
      runtime.invalidate(t.id)
      audit(user, 'plugin.disconnect', t.id, { plugin: def.id })
      return await tenantView(store.getTenant(t.id), user)
    }],
    ['GET', '/tenants/:id/audit/export', async ({ user, params, query, res }) => { const t = tenantOr404(params.id); need(user, 'audit.read', t.id); return auditExport({ user, query, res, tenantId: t.id, name: t.slug }) }],
    ['GET', '/tenants/:id/audit', async ({ user, params }) => { const t = tenantOr404(params.id); need(user, 'audit.read', t.id); return await store.listAudit(t.id) }],

    // members (LOCAL users)
    ['GET', '/tenants/:id/members', async ({ user, params }) => { const t = tenantOr404(params.id); need(user, 'tenant.read', t.id); return await store.listTenantMembers(t.id) }],
    ['POST', '/tenants/:id/members', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'users.tenant.manage', t.id)
      const email = String(body.email ?? '').trim().toLowerCase()
      if (!EMAIL.test(email)) throw new HttpError(400, 'e-mail inválido')
      if (!findRole('tenant', body.role)) throw new HttpError(400, 'papel inválido')
      if (!canGrantRole(user, 'tenant', body.role, t.id)) throw new HttpError(403, 'você não pode dar um papel com permissões que você não tem')
      // Only an owner (or a global role) may create another owner.
      if (body.role === 'owner' && user.memberships[t.id] !== 'owner' && !user.globalRole) throw new HttpError(403, 'só o dono pode nomear outro dono')
      // A client manager adds a membership; they never rename, re-role or
      // re-credential an account that also exists outside their reach.
      const { id: uid, created } = await store.ensureUser({ email, name: body.name })
      await store.setMembership(uid, t.id, body.role)
      let token
      let invite
      let existing = false
      if (body.issueToken || body.issueInvite) {
        const mayCredential = created || canManageAccount(user, await store.getUser(uid))
        // Someone who already signs in keeps their password: the new client just shows up for them.
        const hasLogin = !created && await store.hasPassword(uid)
        if (!mayCredential || (body.issueInvite && hasLogin)) existing = true
        else if (body.issueInvite) invite = await makeInvite(user, uid, `cliente ${t.slug}`)
        else token = await store.issueToken(uid, `convite ${t.slug}`)
      }
      audit(user, 'member.set', t.id, { email, role: body.role, tokenIssued: !!token, invited: !!invite })
      return { ok: true, token, existing, ...invite }
    }],
    ['DELETE', '/tenants/:id/members/:uid', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'users.tenant.manage', t.id)
      const target = await store.getUser(params.uid)
      if (target?.memberships[t.id] === 'owner' && user.memberships[t.id] !== 'owner' && !user.globalRole) throw new HttpError(403, 'só o dono pode remover outro dono')
      await store.setMembership(params.uid, t.id, null)
      audit(user, 'member.remove', t.id, { userId: params.uid })
      return { ok: true }
    }],

    // playground (draft) — SSE
    ['POST', '/tenants/:id/playground', async ({ user, params, body, res, span }) => {
      const t = tenantOr404(params.id)
      need(user, 'playground.use', t.id)
      const text = String(body.text ?? '').slice(0, 4000)
      if (!text.trim()) throw new HttpError(400, 'mensagem vazia')
      // A candidate version can be tried before it reaches anyone.
      const pinned = body.version ? { version: Number(body.version), spec: await store.getVersion(t.id, Number(body.version)) } : undefined
      if (pinned && !pinned.spec) throw new HttpError(404, 'versão não encontrada')
      const release = acquireTurn(t.id)
      try {
        const emit = sse(res)
        await runtime.runTurn({
          tenant: t, channel: body.channel === 'whatsapp' ? 'whatsapp' : 'web', externalId: `playground:${user.id}:${String(body.thread ?? 'default').slice(0, 40)}`,
          contactName: user.name, text, skill: body.skill, agentSlug: body.agent, useDraft: !pinned && body.draft !== false, release: pinned, onEvent: emit, span,
        })
        emit.close()
      } finally { release() }
      return undefined
    }],
    ['POST', '/tenants/:id/playground/reset', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'playground.use', t.id)
      // Same external id as the playground route, so the reset hits the same thread.
      await store.deleteConversationByExternal(t.id, body.channel === 'whatsapp' ? 'whatsapp' : 'web', `playground:${user.id}:${String(body.thread ?? 'default').slice(0, 40)}`)
      runtime.invalidate(t.id)
      return { ok: true }
    }],

    // evals — one YAML suite per client: import, generate from the spec, run against the draft or a version
    ['GET', '/tenants/:id/evals', async ({ user, params }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const saved = store.getSetting(EVALS_KEY(t.id))
      return { yaml: saved?.yaml ?? null, updatedAt: saved?.updatedAt ?? null, by: saved?.by ?? null, lastReport: store.getSetting(`${EVALS_KEY(t.id)}:report`) ?? null }
    }],
    ['PUT', '/tenants/:id/evals', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'agents.edit', t.id)
      const text = String(body.yaml ?? '')
      const { suite, problems } = parseEvalSuite(text)
      if (problems.length) throw new HttpError(400, problems.slice(0, 20).join('; '))
      await store.setSetting(EVALS_KEY(t.id), { yaml: text, updatedAt: new Date().toISOString(), by: user.email })
      audit(user, 'evals.save', t.id, { scenarios: suite.scenarios.length })
      return { ok: true, scenarios: suite.scenarios.length }
    }],
    ['POST', '/tenants/:id/evals/generate', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'tenant.read', t.id)
      const spec = body.draft === false ? (t.published ?? t.draft) : t.draft
      const installed = [...registry.plugins.values()].map(p => p.def)
      const plugins = Object.fromEntries(installed.map(p => [p.id, { enabled: registry.isEnabled(t, p.id) }]))
      const docs = registry.knowledge ? await Promise.resolve(registry.knowledge.listDocs(t.id)).catch(() => []) : []
      return { yaml: dumpEvalSuite(generateEvalSuite({ ...spec, plugins }, { slug: t.slug, docs, plugins: installed })) }
    }],
    ['POST', '/tenants/:id/evals/run', async ({ user, params, body }) => {
      const t = tenantOr404(params.id)
      need(user, 'playground.use', t.id)
      const text = body.yaml ? String(body.yaml) : store.getSetting(EVALS_KEY(t.id))?.yaml
      if (!text) throw new HttpError(400, 'nenhuma suíte salva: envie yaml ou salve uma em PUT /evals')
      const { suite, problems } = parseEvalSuite(registry.currentNames(text))
      if (problems.length) throw new HttpError(400, problems.slice(0, 20).join('; '))
      const pinned = body.version ? { version: Number(body.version), spec: await store.getVersion(t.id, Number(body.version)) } : undefined
      if (pinned && !pinned.spec) throw new HttpError(404, 'versão não encontrada')
      const threads = new Set()
      const send = async (conv, say, skill) => {
        threads.add(conv)
        const release = acquireTurn(t.id)
        let done = {}
        const tools = []
        try {
          await runtime.runTurn({
            tenant: t, channel: 'web', externalId: conv, contactName: 'Eval', text: say, skill,
            useDraft: !pinned && body.draft !== false, release: pinned,
            onEvent: e => { if (e.type === 'tool') tools.push(e.name); if (e.type === 'done') done = e },
          })
        } finally { release() }
        return { text: String(done.reply ?? ''), tools, agent: done.agent, route: done.route, status: done.status, usage: done.usage ?? {}, ms: done.latencyMs }
      }
      let report
      try {
        report = await runEvalSuite(suite, {
          send, toolName: n => registry.toolName(n), newConversation: () => `eval:${user.id}:${randomBytes(6).toString('hex')}`,
          only: typeof body.only === 'string' ? body.only : undefined, sideEffects: body.sideEffects === true, maxTurns: 80,
        })
      } finally {
        // Eval threads are not customer conversations: keep the inbox clean.
        for (const c of threads) await store.deleteConversationByExternal(t.id, 'web', c).catch(() => {})
      }
      const markdown = reportMarkdown(report, { target: `${t.slug} · ${pinned ? `v${pinned.version}` : body.draft === false ? 'publicada' : 'rascunho'}` })
      await store.setSetting(`${EVALS_KEY(t.id)}:report`, { at: new Date().toISOString(), by: user.email, ok: report.ok, gates: report.gates, totals: report.totals, byCategory: report.byCategory })
      audit(user, 'evals.run', t.id, { ok: report.ok, scenarios: report.totals.scenarios, passed: report.totals.passed, costUsd: report.totals.costUsd })
      return { ...report, markdown }
    }],

    // ── GLOBAL administration ─────────────────────────────────────────────
    ['GET', '/global/policy', async ({ user }) => { need(user, 'tenant.read', '__any__'); return { ...DEFAULT_GLOBAL_POLICY, ...store.getSetting('global_policy', {}) } }],
    ['PUT', '/global/policy', async ({ user, body }) => {
      need(user, 'policy.global.edit')
      const problems = validateGlobalPolicy(body.policy ?? {})
      if (problems.length) throw new HttpError(422, problems.join('; '))
      const next = { ...DEFAULT_GLOBAL_POLICY, ...store.getSetting('global_policy', {}), ...body.policy }
      await store.setSetting('global_policy', next)
      for (const t of store.listTenants()) runtime.invalidate(t.id)
      audit(user, 'policy.global.update', null, body.policy)
      return next
    }],
    ['GET', '/global/license', async ({ user }) => {
      need(user, 'tenant.read', '__any__')
      return { ...editionSummary(registry.edition ?? readLicense(null), store), checkin: checkinView() }
    }],
    // The usage report for an installation that cannot reach the check-in server (docs/enterprise.md).
    ['GET', '/global/license/report', async ({ user, res }) => {
      need(user, 'policy.global.edit')
      const report = { ...(await usageReport()), generatedAt: new Date().toISOString() }
      audit(user, 'license.report', null, { edition: report.edition })
      send(res, 200, JSON.stringify(report, null, 2) + '\n', {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="agentpress-usage-${report.generatedAt.slice(0, 10)}.json"`,
      })
      return undefined
    }],
    // Saved in the database so it survives a restart. PRESS_LICENSE_KEY, when set, wins.
    ['PUT', '/global/license', async ({ user, body }) => {
      need(user, 'policy.global.edit')
      const key = typeof body.key === 'string' ? body.key.trim().slice(0, 4096) : ''
      const next = readLicense(key)
      if (key && next.problem) throw new HttpError(422, next.problem)
      await store.setSetting('license_key', key || null)
      audit(user, 'license.update', null, { edition: next.edition, licensee: next.licensee })
      return editionSummary(registry.edition, store)
    }],
    // Provider API keys pasted in Studio. A key in the environment wins and cannot be edited here.
    // Only the source and the last 4 characters ever leave the server (provider-keys.js).
    ['GET', '/global/provider-keys', async ({ user }) => {
      need(user, 'tenant.read', '__any__')
      const edit = can(user, 'policy.global.edit')
      return {
        editable: !!providerKeys && edit && !!providerKeys.secret,
        providers: (llm.catalog?.providers ?? []).filter(p => p.apiKeyEnv).map(p => {
          const st = providerKeys?.status(p.apiKeyEnv) ?? { source: null, last4: '' }
          return { id: p.id, label: p.label, env: p.apiKeyEnv, source: st.source, last4: edit ? st.last4 : '', available: p.available }
        }),
      }
    }],
    ['PUT', '/global/provider-keys/:env', async ({ user, params, body }) => {
      need(user, 'policy.global.edit')
      if (!providerKeys || !keyNames(llm.catalog).has(params.env)) throw new HttpError(404, 'provedor desconhecido')
      await providerKeys.save(params.env, body.key).catch(e => { throw e.status ? new HttpError(e.status, e.message) : e })
      await onProviderKeys?.()
      audit(user, 'provider_key.set', null, { env: params.env })
      return { ok: true, ...providerKeys.status(params.env), llmMode: llm.mode }
    }],
    ['DELETE', '/global/provider-keys/:env', async ({ user, params }) => {
      need(user, 'policy.global.edit')
      if (!providerKeys || !keyNames(llm.catalog).has(params.env)) throw new HttpError(404, 'provedor desconhecido')
      await providerKeys.remove(params.env)
      await onProviderKeys?.()
      audit(user, 'provider_key.remove', null, { env: params.env })
      return { ok: true, ...providerKeys.status(params.env), llmMode: llm.mode }
    }],
    ['GET', '/global/plugins', async ({ user }) => {
      need(user, 'tenant.read', '__any__')
      const tenants = store.listTenants()
      return registry.catalog().map(p => ({
        ...p, settings: p.settings.filter(f => !f.managed),
        connection: p.connection && { ...p.connection, redirectUri: `${trimSlashes(publicUrl)}${CALLBACK_PATH}`, ready: !!oauthClient(registry, registry.get(p.id)) },
        networkOnly: registry.get(p.id)?.scope === 'network',
        global: { allowed: p.global.allowed, settings: maskSecrets(registry.get(p.id), p.global.settings) },
        usage: { enabled: tenants.filter(t => registry.isEnabled(t, p.id)).length, total: tenants.length },
      }))
    }],
    ['PUT', '/global/plugins/:pid', async ({ user, params, body }) => {
      need(user, 'plugins.global.edit')
      const def = registry.get(params.pid)
      if (!def) throw new HttpError(404, 'plugin não instalado')
      const cur = store.getPluginGlobal(def.id)
      const settings = { ...cur.settings }
      for (const f of def.settings ?? []) {
        if (f.managed || !body.settings || !(f.key in body.settings)) continue
        const v = body.settings[f.key]
        if (f.type === 'secret' && v === '••••••') continue
        settings[f.key] = coerceSetting(f, v)
      }
      // `allowed` is the older two-state switch; `mode` is the network state.
      const mode = body.mode ?? (body.allowed === false ? 'blocked' : body.allowed === true && registry.networkMode(def.id) === 'blocked' ? (def.defaultEnabled ? 'default_on' : 'available') : undefined)
      if (mode !== undefined && !NETWORK_MODES.includes(mode)) throw new HttpError(400, 'estado inválido')
      if (body.locked !== undefined && !(Array.isArray(body.locked) && body.locked.every(k => typeof k === 'string'))) throw new HttpError(400, 'locked: lista de campos')
      await store.setPluginGlobal(def.id, { allowed: cur.allowed, settings })
      await registry.setNetworkPlugin(def.id, { mode, locked: body.locked })
      for (const t of store.listTenants()) runtime.invalidate(t.id)
      audit(user, 'plugin.global.update', null, { plugin: def.id, mode, locked: body.locked })
      return { ok: true, mode: registry.networkMode(def.id), locked: registry.lockedSettings(def.id) }
    }],
    ['GET', '/global/rules', async ({ user }) => { need(user, 'tenant.read', '__any__'); return { rules: store.getSetting('network_rules', []) } }],
    ['PUT', '/global/rules', async ({ user, body }) => {
      need(user, 'policy.global.edit')
      const problems = rulesProblems(body.rules, 'regras da rede')
      if (problems.length) throw new HttpError(422, problems.join('; '))
      const rules = body.rules.map(r => r.trim()).filter(Boolean)
      await store.setSetting('network_rules', rules)
      for (const t of store.listTenants()) runtime.invalidate(t.id)
      audit(user, 'rules.network.update', null, { count: rules.length })
      return { rules }
    }],
    ['GET', '/global/roles', async ({ user }) => {
      if (!can(user, 'users.global.manage') && !Object.keys(user.memberships ?? {}).some(tid => can(user, 'users.tenant.manage', tid))) throw new HttpError(403, 'sem permissão: users.global.manage')
      return rolesView()
    }],
    ['PUT', '/global/roles', async ({ user, body }) => {
      need(user, 'users.global.manage')
      needFeature('custom_roles')
      const problems = customRolesProblems(body?.custom)
      if (problems.length) throw new HttpError(400, problems.join('; '))
      const next = body.custom.map(r => ({ id: r.id, label: r.label.trim(), scope: r.scope, grants: [...new Set(r.grants)] }))
      const kept = (scope, id) => next.some(r => r.id === id && r.scope === scope)
      const isCustom = id => customRoles().some(r => r.id === id)
      const orphans = new Set()
      for (const u of await store.listUsers()) {
        if (u.globalRole && isCustom(u.globalRole) && !kept('global', u.globalRole)) orphans.add(u.email)
        for (const role of Object.values(u.memberships)) if (isCustom(role) && !kept('tenant', role)) orphans.add(u.email)
      }
      if (orphans.size) {
        const emails = [...orphans]
        throw new HttpError(409, `há usuários com papéis que seriam removidos ou mudariam de escopo: ${emails.slice(0, 10).join(', ')}${emails.length > 10 ? ` e mais ${emails.length - 10}` : ''}`)
      }
      await store.setSetting('custom_roles', next)
      audit(user, 'roles.update', null, { count: next.length, ids: next.map(r => r.id) })
      return rolesView()
    }],
    ['GET', '/global/users', async ({ user }) => { need(user, 'users.global.manage'); return await store.listUsers() }],
    ['POST', '/global/users', async ({ user, body }) => {
      need(user, 'users.global.manage')
      const email = String(body.email ?? '').trim().toLowerCase()
      if (!EMAIL.test(email)) throw new HttpError(400, 'e-mail inválido')
      if (body.globalRole && !findRole('global', body.globalRole)) throw new HttpError(400, 'papel global inválido')
      if (body.globalRole && !canGrantRole(user, 'global', body.globalRole)) throw new HttpError(403, 'você não pode dar um papel com permissões que você não tem')
      const role = body.globalRole || null
      const existing = await store.getUserByEmail(email)
      if (existing?.globalRole === 'platform_admin' && role !== 'platform_admin' && await store.countGlobalRole('platform_admin') <= 1) {
        throw new HttpError(400, 'este é o último administrador da plataforma; nomeie outro antes')
      }
      const uid = await store.upsertUser({ email, name: body.name ? String(body.name).slice(0, 120) : undefined, globalRole: role })
      const token = body.issueToken ? await store.issueToken(uid, 'convite global') : undefined
      audit(user, 'user.global.set', null, { email, globalRole: role })
      const invite = body.issueInvite ? await makeInvite(user, uid, 'usuário global') : {}
      return { ok: true, token, ...invite }
    }],
    // A fresh invitation link (first access, or a forgotten password). Earlier links stop working.
    ['POST', '/global/users/:uid/invite', async ({ user, params }) => {
      const target = await store.getUser(params.uid)
      if (!target) throw new HttpError(404, 'usuário não encontrado')
      if (!canManageAccount(user, target)) throw new HttpError(403, 'sem permissão para esta conta')
      return await makeInvite(user, target.id, 'reemitido')
    }],
    ['POST', '/global/users/:uid/token', async ({ user, params }) => {
      need(user, 'users.global.manage')
      if (!await store.getUser(params.uid)) throw new HttpError(404, 'usuário não encontrado')
      // Rotation: the new token replaces every old one (a lost or leaked token stops working now).
      await store.revokeUserTokens(params.uid)
      const token = await store.issueToken(params.uid, 'reemitido')
      audit(user, 'user.token.rotate', null, { userId: params.uid })
      return { token }
    }],
    // An administrator sets someone's password (first access, or a reset). Their sessions end.
    ['POST', '/global/users/:uid/password', async ({ user, params, body }) => {
      const target = await store.getUser(params.uid)
      if (!target) throw new HttpError(404, 'usuário não encontrado')
      if (!canManageAccount(user, target)) throw new HttpError(403, 'sem permissão para esta conta')
      const problem = passwordProblem(body.password)
      if (problem) throw new HttpError(400, problem)
      await store.setPasswordHash(target.id, await hashPassword(body.password))
      if (target.id !== user.id) await store.revokeUserTokens(target.id)
      audit(user, 'user.password.set', null, { userId: target.id })
      return { ok: true }
    }],
    ['DELETE', '/global/users/:uid', async ({ user, params }) => {
      need(user, 'users.global.manage')
      if (params.uid === user.id) throw new HttpError(400, 'você não pode remover a si mesmo')
      const target = await store.getUser(params.uid)
      if (!target) throw new HttpError(404, 'usuário não encontrado')
      if (target.globalRole === 'platform_admin' && await store.countGlobalRole('platform_admin') <= 1) throw new HttpError(400, 'não é possível remover o último administrador da plataforma')
      await store.deleteUser(params.uid)
      audit(user, 'user.delete', null, { userId: params.uid, email: target.email })
      return { ok: true }
    }],
    ['GET', '/global/audit/export', async ({ user, query, res }) => { need(user, 'audit.read', '__any__'); return auditExport({ user, query, res, tenantId: null, name: 'global', chain: true }) }],
    ['GET', '/global/audit', async ({ user }) => { need(user, 'audit.read', '__any__'); return { brokenAt: await store.verifyAudit(), entries: await store.listAudit(null) } }],
    ['GET', '/global/usage', async ({ user }) => {
      need(user, 'runs.read', '__any__')
      return { total: await store.usage(null), tenants: await Promise.all(store.listTenants().map(async t => ({ slug: t.slug, name: t.name, ...await store.usage(t.id) }))) }
    }],
    ...telemetryRoutes({ telemetry, can, need, tenantOr404, HttpError, audit }),
    ['PUT', '/global/pricing', async ({ user, body }) => { need(user, 'policy.global.edit'); await store.setSetting('pricing', body.pricing ?? {}); audit(user, 'pricing.update', null, body.pricing); return runtime.pricing() }],
  ])

  // ── public chat API ───────────────────────────────────────────────────────
  const publicTenant = slugOrKey => {
    const t = store.getTenantBySlug(slugOrKey) ?? store.getTenantByPublicKey(slugOrKey)
    if (!t?.published) throw new HttpError(404, 'assistente não encontrado')
    if (!(t.published.channels?.web?.enabled ?? true)) throw new HttpError(404, 'canal web desativado')
    return t
  }

  // The visitor id is the only credential of an anonymous visitor's thread:
  // the chat page draws 128 random bits, so it cannot be guessed.
  /** The attribution under the public chat. Hidden only by `theme.hide_branding` with the `white_label` feature. */
  const POWERED_BY = { text: 'Feito com AgentPress', url: 'https://agentpress.com.br/?utm_source=chat&utm_medium=powered_by' }
  const VISITOR = /^[A-Za-z0-9_-]{16,64}$/
  const pub = router([
    // Studio sign-in with e-mail + password. Returns a session token that expires.
    ['POST', '/auth/login', async ({ body, req }) => {
      const ip = clientIp(req, L.trustProxy)
      const email = String(body.email ?? '').trim().toLowerCase().slice(0, 254)
      limit(loginByIp, ip, 'tentativas demais; aguarde um minuto')
      limit(loginByEmail, email || '-', 'tentativas demais para esta conta; aguarde um minuto')
      // Durable cap across serverless instances: the in-memory limiters above are per instance.
      const since = new Date(Date.now() - 15 * 60_000).toISOString()
      if (EMAIL.test(email) && await store.countAuditSince('auth.login_failed', since, JSON.stringify(email)) >= LOCKOUT_FAILS) {
        throw new HttpError(429, 'muitas tentativas para esta conta; aguarde 15 minutos', { 'retry-after': '900' })
      }
      const row = EMAIL.test(email) ? await store.passwordHashFor(email) : undefined
      // Always run one scrypt, so an unknown e-mail answers as slowly as a wrong password.
      const ok = await verifyPassword(String(body.password ?? ''), row?.hash || DUMMY_HASH) && !!row?.hash
      if (!ok) {
        void store.audit('anonymous', 'auth.login_failed', { detail: { email, ip: ipHash(ip) } })
        throw new HttpError(401, 'e-mail ou senha incorretos')
      }
      const token = await store.issueToken(row.id, 'login', { ttlDays: SESSION_DAYS })
      const user = await store.getUser(row.id)
      audit(user, 'auth.login', null, { ip: ipHash(ip) })
      return { token, user, expiresInDays: SESSION_DAYS }
    }],
    // First access: no admin yet, so the Studio asks whether to show the sign-in or the first-access form.
    ['GET', '/auth/first-access', async ({ req }) => {
      limit(readsByIp, clientIp(req, L.trustProxy))
      const { needsAdmin, codeConfigured, expired } = await firstAccessStatus(store)
      return { needsAdmin, codeConfigured, expired }
    }],
    // The person who deployed creates the platform admin with the one-time setup code (first-access.js).
    ['POST', '/auth/first-access', async ({ body, req }) => {
      const ip = clientIp(req, L.trustProxy)
      limit(loginByIp, ip, 'tentativas demais; aguarde um minuto')
      limit(firstAccessAll, 'all', 'tentativas demais; aguarde um minuto')
      let created
      try { created = await completeFirstAccess(store, body) } catch (e) {
        if (e.status === 403) void store.audit('anonymous', 'auth.first_access_refused', { detail: { ip: ipHash(ip) } })
        throw e.status ? new HttpError(e.status, e.message) : e
      }
      const token = await store.issueToken(created.id, 'login', { ttlDays: SESSION_DAYS })
      const user = await store.getUser(created.id)
      audit(user, 'auth.first_access', null, { email: user.email, ip: ipHash(ip) })
      return { token, user, expiresInDays: SESSION_DAYS }
    }],
    // Sign-in methods besides the password (SSO plugins, signin.js). Empty when none is licensed and set up.
    ['GET', '/auth/sso', async () => ({ methods: signInMethods(registry) })],
    ['POST', '/auth/sso/:pid/start', async ({ params, body, req }) => {
      limit(loginByIp, clientIp(req, L.trustProxy), 'tentativas demais; aguarde um minuto')
      return await connectionCall(() => startSignIn(registry, { pluginId: params.pid, browser: body.browser, publicUrl: trimSlashes(publicUrl) }))
    }],
    // Only people an administrator already added can sign in: SSO proves who they are, not that they belong here.
    ['POST', '/auth/sso/finish', async ({ body, req }) => {
      const ip = clientIp(req, L.trustProxy)
      limit(loginByIp, ip, 'tentativas demais; aguarde um minuto')
      const who = await connectionCall(() => finishSignIn(registry, { code: body.code, state: body.state, browser: body.browser, publicUrl: trimSlashes(publicUrl) }))
      const user = await store.getUserByEmail(who.email)
      if (!user) {
        void store.audit('anonymous', 'auth.sso_refused', { detail: { email: who.email, plugin: who.pluginId, ip: ipHash(ip) } })
        throw new HttpError(403, 'este e-mail não tem acesso ao Studio; peça a um administrador para adicionar você')
      }
      const token = await store.issueToken(user.id, 'login', { ttlDays: SESSION_DAYS })
      audit(user, 'auth.login', null, { ip: ipHash(ip), method: 'sso', plugin: who.pluginId })
      return { token, user, expiresInDays: SESSION_DAYS }
    }],
    // Invitation link: who is it for? (POST, so the token never lands in access logs.)
    ['POST', '/auth/invite', async ({ body, req }) => {
      limit(loginByIp, clientIp(req, L.trustProxy), 'tentativas demais; aguarde um minuto')
      const u = INVITE.test(String(body.token ?? '')) ? await store.userForInvite(body.token) : undefined
      if (!u) throw new HttpError(404, 'convite inválido ou expirado; peça um novo link a quem convidou você')
      return { email: u.email, name: u.name }
    }],
    // Accept: choose a password, spend the link, start a session.
    ['POST', '/auth/invite/accept', async ({ body, req }) => {
      const ip = clientIp(req, L.trustProxy)
      limit(loginByIp, ip, 'tentativas demais; aguarde um minuto')
      const tok = String(body.token ?? '')
      const u = INVITE.test(tok) ? await store.userForInvite(tok) : undefined
      if (!u) throw new HttpError(404, 'convite inválido ou expirado; peça um novo link a quem convidou você')
      const problem = passwordProblem(body.password)
      if (problem) throw new HttpError(400, problem)
      const hash = await hashPassword(body.password)
      // Only one request may spend the link, even when two arrive together.
      if (!await store.consumeInvite(tok)) throw new HttpError(404, 'convite inválido ou expirado; peça um novo link a quem convidou você')
      await store.setPasswordHash(u.id, hash)
      await store.revokeUserTokens(u.id)
      const token = await store.issueToken(u.id, 'login', { ttlDays: SESSION_DAYS })
      audit(u, 'user.invite.accept', null, { userId: u.id, ip: ipHash(ip) })
      return { token, user: await store.getUser(u.id), expiresInDays: SESSION_DAYS }
    }],
    ['GET', '/site/:slug', async ({ params, query, req }) => {
      limit(readsByIp, clientIp(req, L.trustProxy))
      const t = publicTenant(params.slug)
      // A visitor in a canary sees that version's look too, not only its answers.
      const visitor = String(query.get('visitor') ?? '')
      const s = (VISITOR.test(visitor) && assignRelease(t, `web:${visitor}`).spec) || t.published
      // Only what a visitor should see about each agent: its public look.
      const agents = (s.agents ?? []).filter(a => !a.internal).map(a => ({ slug: a.slug, name: a.theme?.display_name || a.name, avatar: a.theme?.avatar ?? null, color: a.theme?.color ?? null }))
      return { slug: t.slug, name: s.name, language: s.language ?? 'pt-BR', theme: s.theme ?? {}, branding: s.theme?.hide_branding === true && hasFeature(registry.edition, 'white_label') ? null : POWERED_BY, agents, skills: (s.skills ?? []).map(k => ({ name: k.name, label: k.label, prompt: k.prompt })), status: t.status }
    }],
    // What Studio needs before anyone signs in: the product's name and language.
    ['GET', '/meta', () => ({ product: { name: PRODUCT.name }, language: PRODUCT.language })],
    // The texts of one language: core, plugins and the product's own wording (pt-BR: only the latter).
    // Public, like the Studio and chat code that reads it; cached by ETag.
    ['GET', '/i18n/:locale', ({ params, req, res }) => {
      limit(readsByIp, clientIp(req, L.trustProxy))
      if (!Object.hasOwn(LOCALES, params.locale)) throw new HttpError(404, 'idioma não encontrado')
      const body = JSON.stringify(catalogFor(params.locale))
      const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`
      const headers = { etag, 'cache-control': 'public, max-age=300, must-revalidate', 'content-security-policy': API_CSP }
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ...BASE_HEADERS, ...headers }); res.end(); return undefined }
      res.writeHead(200, { ...BASE_HEADERS, ...headers, 'content-type': 'application/json' })
      res.end(body)
      return undefined
    }],
    ['GET', '/history', async ({ query, req, res }) => {
      limit(readsByIp, clientIp(req, L.trustProxy))
      const t = publicTenant(query.get('site') ?? '')
      res.pressLocale = visitorLocale(t)
      const visitor = String(query.get('visitor') ?? '')
      if (!VISITOR.test(visitor)) throw new HttpError(400, 'visitor inválido')
      // Read-only: a GET never creates a conversation.
      const c = await store.findConversation(t.id, 'web', visitor)
      if (!c) return { status: 'bot', messages: [] }
      return { status: c.status, messages: (await store.listMessages(t.id, c.id, 60)).filter(m => m.role !== 'system') }
    }],
    ['POST', '/chat', async ({ body, req, res, span }) => {
      const ip = clientIp(req, L.trustProxy)
      limit(chatByIp, ip)
      const t = publicTenant(String(body.site ?? ''))
      res.pressLocale = visitorLocale(t)
      const visitor = String(body.visitor ?? '')
      if (!VISITOR.test(visitor)) throw new HttpError(400, 'visitor inválido')
      limit(chatByVisitor, `${t.id}:${visitor}`, 'você está enviando mensagens rápido demais; aguarde um pouco')
      const text = String(body.text ?? '').slice(0, 4000)
      if (!text.trim()) throw new HttpError(400, 'mensagem vazia')
      const release = acquireTurn(t.id)
      try {
        const emit = sse(res)
        await runtime.runTurn({ tenant: t, channel: 'web', externalId: visitor, text, skill: typeof body.skill === 'string' ? body.skill : undefined, onEvent: emit, span })
        emit.close()
      } finally { release() }
      return undefined
    }],
  ])

  // ── mount ────────────────────────────────────────────────────────────────
  /**
   * @param {boolean} authed  admin API: authenticate BEFORE matching, so an
   *   anonymous caller cannot map the route table from 404-vs-401.
   * @param {boolean} cors    public API only: the chat is embedded on client
   *   sites. The admin API is same-origin (Studio) and sends no CORS headers.
   */
  const handle = (table, prefix, { authed, cors }) => async (req, res) => {
    const url = new URL(req.url, 'http://x')
    const path = url.pathname.slice(prefix.length) || '/'
    // Studio says which language its person reads; a client without the header keeps Portuguese.
    res.pressLocale = matchLocale(req.headers['x-press-locale'])
    if (cors) {
      res.setHeader('access-control-allow-origin', '*')
      res.setHeader('access-control-allow-headers', 'content-type, x-press-locale')
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
      if (req.method === 'OPTIONS') return send(res, 204, '', { 'access-control-max-age': '600' })
    }
    // One span per API call: who did what, to which client, with what result.
    // That is the access log the audit needs (who read the leads, who exported).
    const span = telemetry.span('http.request', { attrs: { api: prefix, method: req.method, path, ipHash: ipHash(clientIp(req, L.trustProxy)) } })
    let m
    let auth
    try {
      // Postgres: the store loads its cached rows at boot; requests wait for that once.
      await store.ready
      // This instance may have slept through another one's publish or rollback.
      await store.fresh?.()
      auth = authed ? await authenticate(req) : undefined
      if (auth) span.set({ attrs: { actor: auth.user.email, actorId: auth.user.id, authDisabled: auth.authDisabled || undefined } })
      m = table(req.method, path)
      if (!m) throw new HttpError(404, `rota não encontrada: ${req.method} ${path}`)
      span.set({ attrs: { route: m.pattern } })
      const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req, path.endsWith('/knowledge/upload') || path.endsWith('/knowledge/retrieval/check') ? 15_000_000 : 2_000_000) : {}
      const out = await m.fn({ user: auth?.user, token: auth?.token, params: m.params, body, query: url.searchParams, req, res, span })
      if (out !== undefined && !res.headersSent) send(res, 200, out)
    } catch (e) {
      const known = e instanceof HttpError
      const status = known ? e.status : 500
      // Internal errors are logged with a reference; the caller gets only the reference.
      const ref = known ? undefined : Math.random().toString(36).slice(2, 10)
      if (!known) {
        ctx.logger?.warn?.('press http [%s] %s %s: %s', ref, req.method, url.pathname, e?.stack ?? e)
        span.log('error', `unhandled error in ${req.method} ${m?.pattern ?? path}: ${e?.message ?? e}`, { attrs: { ref, stack: String(e?.stack ?? '').slice(0, 4000) } })
      }
      span.set({ attrs: { error: known ? e.message : `internal (${ref})` } })
      if (!res.headersSent) send(res, status, known ? { error: e.message } : { error: 'erro interno', ref }, known ? e.headers : {})
      else if (!res.writableEnded) res.end()
    } finally {
      const code = res.statusCode
      // The explorer polls itself every few seconds: successful telemetry reads are not news.
      const selfRead = req.method === 'GET' && code < 400 && /\/telemetry\//.test(path)
      if (!selfRead) {
        if (m?.params?.id && !span.ctx.tenantId) {
          const t = store.getTenant(m.params.id) ?? store.getTenantBySlug(m.params.id)
          if (t) span.set({ tenantId: t.id })
        }
        span.end({ status: code >= 500 ? 'error' : code >= 400 ? 'client_error' : 'ok', level: code >= 500 ? 'error' : code === 401 || code === 403 || code === 429 ? 'warn' : 'info', attrs: { statusCode: code } })
      }
    }
  }

  const root = resolve(staticRoot)
  const serveStatic = (dir, fallbackFile, csp) => async (req, res, rel) => {
    const base = join(root, dir)
    const file = normalize(join(base, rel))
    if (file !== base && !file.startsWith(base + sep)) return send(res, 403, 'proibido')
    // A page's error ("não encontrado") follows the browser's language; the pages themselves are translated by their own script.
    res.pressLocale = acceptLocale(req.headers['accept-language'])
    const headers = { 'content-security-policy': csp, ...(csp !== CHAT_CSP ? { 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin' } : {}) }
    // The product's name goes into the pages themselves, so the sign-in screen has it before anyone is signed in.
    const fill = (data, name) => (extname(name) === '.html' ? data.toString('utf8').replaceAll('__PRODUCT_NAME__', escHtml(PRODUCT.name)).replaceAll('__GENERATOR__', 'AgentPress') : data)
    try {
      const data = await readFile(file)
      send(res, 200, fill(data, file), { ...headers, 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' })
    } catch {
      if (!fallbackFile) return send(res, 404, 'não encontrado')
      const data = await readFile(join(base, fallbackFile))
      send(res, 200, fill(data, fallbackFile), { ...headers, 'content-type': MIME['.html'], 'cache-control': 'no-cache' })
    }
  }

  /** The translation engine is the core's own file, so Studio, the chat page and the server cannot drift apart. */
  const engineScript = (res, csp) => readFile(new URL('./i18n-text.js', import.meta.url)).then(d => send(res, 200, d, { 'content-security-policy': csp, 'content-type': MIME['.js'], 'cache-control': 'no-cache' }))
  const studio = serveStatic('studio', 'index.html', STUDIO_CSP)
  const web = serveStatic('web', 'chat.html', CHAT_CSP)

  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: '/press/api', handler: handle(api, '/press/api', { authed: true, cors: false }) }))
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: '/press/v1', handler: handle(pub, '/press/v1', { authed: false, cors: true }) }))
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: '/press/studio', handler: (req, res) => {
      const rel = new URL(req.url, 'http://x').pathname.slice('/press/studio'.length).replace(/^\/+/, '') || 'index.html'
      if (rel === 'i18n-text.js') return engineScript(res, STUDIO_CSP)
      return studio(req, res, rel)
    },
  }))
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: '/c', handler: (req, res) => {
      const parts = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean)
      const asset = parts.length > 2 ? parts.slice(2).join('/') : 'chat.html'
      if (asset === 'i18n-text.js') return engineScript(res, CHAT_CSP)
      return web(req, res, asset)
    },
  }))
  // Where a tool sends the person back. No session here: Studio finishes it, signed in (the fragment never reaches a server log).
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: CALLBACK_PATH, handler: (req, res) => {
      const q = new URL(req.url, 'http://x').searchParams
      const back = new URLSearchParams(q.get('code') && q.get('state') ? { code: q.get('code'), state: q.get('state') } : { error: String(q.get('error') ?? 'sem código').slice(0, 100) })
      res.writeHead(302, { location: `/press/studio/#/conectar?${back}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
      res.end()
    },
  }))
  // Where an SSO provider sends the person back (signin.js). Studio finishes it from the fragment.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: SIGNIN_CALLBACK_PATH, handler: (req, res) => {
      const q = new URL(req.url, 'http://x').searchParams
      const back = new URLSearchParams(q.get('code') && q.get('state') ? { code: String(q.get('code')).slice(0, 4096), state: String(q.get('state')).slice(0, 2048) } : { error: String(q.get('error_description') ?? q.get('error') ?? 'sem código').slice(0, 200) })
      res.writeHead(302, { location: `/press/studio/#/sso?${back}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
      res.end()
    },
  }))
  // Scheduled jobs (kanban worker, inbox polls). Vercel Cron calls this with
  // `Authorization: Bearer $CRON_SECRET`; without that secret the route does not exist.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/press/cron/tick', handler: async (req, res) => {
      const secret = process.env.CRON_SECRET || process.env.PRESS_CRON_SECRET || ''
      const got = Buffer.from(String(req.headers.authorization ?? ''))
      const want = Buffer.from(`Bearer ${secret}`)
      if (!secret || got.length !== want.length || !timingSafeEqual(got, want)) return send(res, 404, { error: 'não encontrado' })
      try { await store.ready } catch { return send(res, 503, { ok: false, error: 'banco indisponível' }) }
      await store.fresh?.()
      const budget = Math.max(5_000, Math.min(240_000, Number(process.env.PRESS_CRON_BUDGET_MS) || 50_000))
      const deadline = Date.now() + budget
      const out = {}
      for (const [id, run] of jobs) {
        const t0 = Date.now()
        try { out[id] = { ok: true, result: (await run({ deadline })) ?? null, ms: Date.now() - t0 } }
        catch (e) { ctx.logger?.warn?.('press: job %s: %s', id, e?.message ?? e); out[id] = { ok: false, ms: Date.now() - t0 } }
      }
      // Serverless hosts have no timer: the daily check-in rides on the tick (it keeps to once a day itself).
      await checkin?.tick()
      send(res, 200, { ok: true, jobs: out })
    },
  }))
  // Liveness + readiness for a load balancer. Deliberately minimal: no plugin
  // or client names for an anonymous caller.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/press/health', handler: async (_req, res) => {
      let db = true
      try { await store.ready; await store.ping() } catch { db = false }
      const killed = runtime.killed()
      send(res, db ? 200 : 503, { ok: db && !killed, ready: boot ? boot.ready && !boot.error : true, bootFailed: boot ? !!boot.error : false, db, store: store.kind, cacheSync: store.syncStatus?.().connected ?? null, knowledge: knowledge.kind, killSwitch: killed, llmMode: llm.mode, liveSessions: runtime.live.size, turnsInFlight: turns.inFlight })
    },
  }))
  // The landing page at the root (the same files Vercel serves from its CDN).
  const siteUrl = trimSlashes(publicUrl)
  const site = discoverSite(join(root, 'site'))
  /** Generated pages (scripts/site/build.mjs): /<section>/ and /<section>/<slug>/. The names are slugs read from disk at boot. */
  const SITE_PAGE = site.sections.size ? new RegExp(`^/(${[...site.sections].join('|')})(?:/([a-z0-9]+(?:-[a-z0-9]+)*))?/?$`) : null
  const siteFile = async (req, res, name, status = 200) => {
    try {
      let data = await readFile(join(root, 'site', name))
      if (/\.(html|txt|xml)$/.test(name)) data = data.toString('utf8').replaceAll('__SITE_URL__', siteUrl).replaceAll('__BUILD_DATE__', new Date().toISOString().slice(0, 10))
      send(res, status, data, { 'content-security-policy': SITE_CSP, 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin', 'content-type': MIME[extname(name)] ?? 'application/octet-stream', 'cache-control': 'no-cache',
        // Webmail shows it from another site.
        ...(name === 'logo.png' ? { 'cross-origin-resource-policy': 'cross-origin' } : {}) })
    } catch { send(res, 404, 'não encontrado') }
  }
  ctx.effect(() => ctx.webServer.registerFallback((req, res) => {
    const url = new URL(req.url, 'http://x')
    const path = url.pathname
    const name = path === '/' ? 'index.html' : path.slice(1)
    if (/text\/html/.test(req.headers.accept ?? '')) res.pressLocale = acceptLocale(req.headers['accept-language'])
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 404, 'não encontrado')
    // A product without a landing page opens on its Studio.
    if (path === '/' && !site.files.has('index.html')) { res.writeHead(302, { location: '/press/studio/', 'cache-control': 'no-cache' }); return res.end() }
    if (site.files.has(name)) return siteFile(req, res, name)
    if (name === 'analytics.js') return send(res, 200, ANALYTICS_STUB, { 'content-type': MIME['.js'], 'cache-control': 'no-cache' })
    // The pattern admits only the slugs discovered at boot, so it cannot leave apps/site.
    const m = SITE_PAGE?.exec(path)
    if (m && !path.endsWith('/')) { res.writeHead(308, { location: `${path}/${url.search}` }); return res.end() }
    if (m) return siteFile(req, res, m[2] ? `${m[1]}/${m[2]}/index.html` : `${m[1]}/index.html`)
    // A person who mistypes a page gets the site's 404 page; API clients keep the short answer.
    if (!path.startsWith('/press/') && /text\/html/.test(req.headers.accept ?? '') && site.notFound) return siteFile(req, res, '404.html', 404)
    send(res, 404, 'não encontrado')
  }))
}
