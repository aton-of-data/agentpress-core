/**
 * Editions: what this installation may hold. Community is free and has caps on
 * projects (clients) and agents; a signed licence key lifts them.
 *
 * A licence key is `apl1.<payload>.<signature>`, both parts base64url. The
 * payload is JSON; the signature is Ed25519 over the payload bytes, made with
 * the vendor's private key (`scripts/license.mjs sign`). Verification needs
 * only the public key below, so it works offline and never calls home.
 *
 * @module
 */
import { createPublicKey, verify } from 'node:crypto'

/**
 * The vendor's Ed25519 public key (SPKI PEM). `null` until the maintainers
 * generate a key pair with `node scripts/license.mjs keygen`: until then every
 * key is refused and the installation runs as Community.
 * @type {string | null}
 */
export const VENDOR_PUBLIC_KEY = null

/** Caps of the free edition. `null` means no cap. */
export const COMMUNITY = Object.freeze({ projects: 3, agents: 10 })

/**
 * The two editions: Community (free, no key) and Enterprise (a key). A key sets
 * its own caps and may add features.
 */
export const EDITIONS = Object.freeze({
  community: { label: 'Community', features: [] },
  enterprise: { label: 'Enterprise', features: ['sso', 'custom_roles', 'audit_export', 'white_label'] },
})

/** A key keeps working this long after `exp`, so a late renewal does not stop production. */
export const GRACE_DAYS = 14

const PREFIX = 'apl1'
const DAY = 86_400_000
const cap = n => (n === null || (Number.isInteger(n) && n >= 0) ? n : undefined)

/**
 * Read a licence key. Never throws: a bad key gives Community plus the reason.
 * @param {string | undefined | null} key
 * @param {{ publicKey?: string | null, now?: number }} [opts]
 * @returns {Edition}
 *
 * @typedef {{ edition: string, label: string, licensee: string | null, projects: number | null,
 *   agents: number | null, features: string[], expires: string | null, grace: boolean, problem: string | null }} Edition
 */
export function readLicense(key, { publicKey = VENDOR_PUBLIC_KEY, now = Date.now() } = {}) {
  const community = problem => ({
    edition: 'community', label: EDITIONS.community.label, licensee: null, ...COMMUNITY,
    features: [], expires: null, grace: false, problem,
  })
  const raw = String(key ?? '').trim()
  if (!raw) return community(null)
  if (raw.length > 4096) return community('chave de licença longa demais')
  const parts = raw.split('.')
  if (parts.length !== 3 || parts[0] !== PREFIX) return community('chave de licença em formato desconhecido')
  if (!publicKey) return community('esta instalação não tem chave pública para verificar licenças')
  let payload
  try {
    const body = Buffer.from(parts[1], 'base64url')
    const sig = Buffer.from(parts[2], 'base64url')
    if (!verify(null, body, createPublicKey(publicKey), sig)) return community('assinatura da licença inválida')
    payload = JSON.parse(body.toString('utf8'))
  } catch {
    return community('assinatura da licença inválida')
  }
  if (!payload || payload.v !== 1 || !Object.hasOwn(EDITIONS, payload.edition)) return community('licença com versão ou edição desconhecida')
  const projects = cap(payload.projects ?? null)
  const agents = cap(payload.agents ?? null)
  if (projects === undefined || agents === undefined) return community('licença com limites inválidos')
  if (payload.exp !== undefined && payload.exp !== null && typeof payload.exp !== 'string') return community('licença com validade inválida')
  const expMs = payload.exp ? Date.parse(payload.exp) : NaN
  if (payload.exp && Number.isNaN(expMs)) return community('licença com validade inválida')
  if (!Number.isNaN(expMs) && now > expMs + GRACE_DAYS * DAY) return community(`licença vencida em ${payload.exp.slice(0, 10)}`)
  const extra = Array.isArray(payload.features) ? payload.features.filter(f => typeof f === 'string' && /^[a-z0-9_]{1,40}$/.test(f)) : []
  return {
    edition: payload.edition,
    label: EDITIONS[payload.edition].label,
    licensee: typeof payload.sub === 'string' ? payload.sub.slice(0, 200) : null,
    projects,
    agents,
    features: [...new Set([...EDITIONS[payload.edition].features, ...extra])],
    expires: payload.exp ?? null,
    grace: !Number.isNaN(expMs) && now > expMs,
    problem: null,
  }
}

/** @param {Edition | undefined} edition @param {string} feature */
export function hasFeature(edition, feature) {
  return !!edition?.features.includes(feature)
}

/** Agents in a stored spec. */
const agentCount = spec => (Array.isArray(spec?.agents) ? spec.agents.length : 0)

/**
 * Why a new project cannot be created, or `null` when it can.
 * @param {Edition | undefined} edition no edition means no caps (tests, embedding)
 * @param {{ listTenants(): Array<{ draft?: any }> }} store
 * @param {any} spec the new project's spec
 */
export function projectCapacityProblem(edition, store, spec) {
  if (!edition) return null
  const tenants = store.listTenants()
  if (edition.projects !== null && tenants.length + 1 > edition.projects) {
    return `a edição ${edition.label} permite até ${edition.projects} projetos; esta instalação já tem ${tenants.length}`
  }
  return agentCapacityProblem(edition, store, null, spec)
}

/**
 * Why a project's agents cannot change to `spec`, or `null` when they can.
 * Counts agents across every project. Removing or editing agents is always
 * allowed, so an installation above its cap (after a licence ends) still works.
 * @param {Edition | undefined} edition
 * @param {{ listTenants(): Array<{ id: string, draft?: any }> }} store
 * @param {string | null} tenantId the project being changed; `null` for a new one
 * @param {any} spec
 */
export function agentCapacityProblem(edition, store, tenantId, spec) {
  if (!edition || edition.agents === null) return null
  let others = 0
  let current = 0
  for (const t of store.listTenants()) {
    if (t.id === tenantId) current = agentCount(t.draft)
    else others += agentCount(t.draft)
  }
  const next = agentCount(spec)
  if (next <= current || others + next <= edition.agents) return null
  return `a edição ${edition.label} permite até ${edition.agents} agentes no total; esta instalação já tem ${others + current}`
}

/** What Studio and `GET /meta` may show. Never the key itself. */
export function editionSummary(edition, store) {
  const tenants = store.listTenants()
  return {
    edition: edition.edition, label: edition.label, licensee: edition.licensee,
    expires: edition.expires, grace: edition.grace, problem: edition.problem, features: edition.features,
    limits: { projects: edition.projects, agents: edition.agents },
    usage: { projects: tenants.length, agents: tenants.reduce((n, t) => n + agentCount(t.draft), 0) },
  }
}
