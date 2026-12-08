/**
 * Editions: what this installation may hold. Community is free and has caps on
 * projects (clients) and agents; a signed licence key lifts them.
 *
 * A licence key is `apl2.<payload>.<ed25519 signature>.<ml-dsa-65 signature>`,
 * all parts base64url. The payload is JSON. Both signatures cover
 * `LICENCE_DOMAIN + payload bytes`, made with the vendor's private keys in the
 * maintainers' private tooling. Verification needs only the public keys in
 * `VENDOR_KEYS`, so it works offline and never calls home. Format and
 * verification rules: docs/licence-keys.md.
 *
 * @module
 */
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'

/**
 * The vendor's public keys, one entry per key pair: `{ kid, ed25519, mldsa65 }`
 * with both keys as SPKI PEM. Only
 * the holder of the private keys can sign licences this build accepts. Empty
 * until the maintainers add their keys: with no entry every key is refused.
 * @type {ReadonlyArray<Readonly<{ kid: string, ed25519: string, mldsa65: string }>>}
 */
export const VENDOR_KEYS = Object.freeze([])

/** Key ids (`kid`) that no longer sign valid licences, for example after a theft. */
export const REVOKED_KIDS = Object.freeze([])

/** Licence ids (`jti`) that were revoked, for example after a refund. */
export const REVOKED_LICENCES = Object.freeze([])

/** Prefixed to the payload bytes before signing, so a signature cannot be reused for anything else. */
export const LICENCE_DOMAIN = 'agentpress-licence-v2\0'

/** The only audience a licence may name. */
export const LICENCE_AUD = 'agentpress-core'

/** Sizes of the raw signatures: Ed25519 and ML-DSA-65. */
export const SIG_BYTES = Object.freeze({ ed25519: 64, mldsa65: 3309 })

/** Bytes that both signatures cover. @param {Buffer} payload */
export const licenceMessage = payload => Buffer.concat([Buffer.from(LICENCE_DOMAIN, 'utf8'), payload])

let pqProbe
/** Whether this Node can verify and sign ML-DSA-65 (Node 24.7 or newer). */
export function supportsMlDsa() {
  if (pqProbe === undefined) {
    try { generateKeyPairSync('ml-dsa-65'); pqProbe = true } catch { pqProbe = false }
  }
  return pqProbe
}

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

const PREFIX = 'apl2'
const MAX_KEY = 16 * 1024
const DAY = 86_400_000
const PQ_NOTE = 'verificação pós-quântica indisponível neste Node; use Node 24 ou mais novo'
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/
const MAX_FEATURES = 32
const PEM = /^-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----\s*$/
const cap = n => (n === null || (Number.isSafeInteger(n) && n >= 0) ? n : undefined)
/** Decode base64url only when `s` is the one canonical spelling of its bytes: no alternative strings, so no malleability. */
const decode = s => {
  if (s.length % 4 === 1) return null
  const buf = Buffer.from(s, 'base64url')
  return buf.toString('base64url') === s ? buf : null
}
/** Milliseconds of a UTC ISO-8601 stamp with a `Z`, else NaN. A zone-less stamp would depend on the host's time zone. */
const stamp = v => (typeof v === 'string' && STAMP.test(v) ? Date.parse(v) : NaN)
/** The REQUIRE_PQ switch fails closed: anything but an explicit off value turns it on. */
const pqRequired = () => !['', '0', 'false', 'no', 'off'].includes((process.env.PRESS_LICENSE_REQUIRE_PQ ?? '').trim().toLowerCase())
const keyOfType = (pem, type) => {
  const k = createPublicKey(pem)
  return k.asymmetricKeyType === type ? k : null // null makes `verify` throw, which the caller treats as a failed signature
}

/**
 * Read a licence key. Never throws: a bad key gives Community plus the reason.
 * `pqAvailable`, `revokedKids` and `revokedLicences` exist for tests (the lists add to the shipped ones).
 * @param {string | undefined | null} key
 * @param {{ keys?: ReadonlyArray<{ kid: string, ed25519: string, mldsa65: string }>, now?: number, requirePq?: boolean, pqAvailable?: boolean, revokedKids?: string[], revokedLicences?: string[] }} [opts]
 * @returns {Edition}
 *
 * @typedef {{ edition: string, label: string, licensee: string | null, projects: number | null,
 *   agents: number | null, features: string[], expires: string | null, grace: boolean, problem: string | null,
 *   pq: boolean | null, pqNote: string | null }} Edition
 */
export function readLicense(key, { keys = VENDOR_KEYS, now = Date.now(), requirePq, pqAvailable, revokedKids = [], revokedLicences = [] } = {}) {
  const community = problem => ({
    edition: 'community', label: EDITIONS.community.label, licensee: null, ...COMMUNITY,
    features: [], expires: null, grace: false, problem, pq: null, pqNote: null,
  })
  try {
    return verifyLicense(String(key ?? ''), keys, now, requirePq ?? pqRequired(), pqAvailable ?? supportsMlDsa(), community, { kids: [...REVOKED_KIDS, ...revokedKids], licences: [...REVOKED_LICENCES, ...revokedLicences] })
  } catch {
    return community('licença inválida')
  }
}

function verifyLicense(input, keys, now, requirePq, pqAvailable, community, revoked) {
  if (!Number.isFinite(now)) return community('relógio inválido')
  const raw = input.trim()
  if (!raw) return community(null)
  if (raw.length > MAX_KEY) return community('chave de licença longa demais')
  const parts = raw.split('.')
  if (parts.length !== 4 || parts[0] !== PREFIX) return community('chave de licença em formato desconhecido')
  if (!Array.isArray(keys) || keys.length === 0) return community('esta instalação não tem chave pública para verificar licenças')
  if (!parts.slice(1).every(p => /^[A-Za-z0-9_-]+$/.test(p))) return community('chave de licença em formato desconhecido')
  const [body, edSig, pqSig] = parts.slice(1).map(decode)
  if (!body || !edSig || !pqSig) return community('chave de licença em formato desconhecido')
  let payload
  try { payload = JSON.parse(body.toString('utf8')) } catch { return community('assinatura da licença inválida') }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return community('assinatura da licença inválida')
  // The kid is read before the signature is checked only to choose the key; nothing else is trusted until both signatures pass.
  const entry = typeof payload.kid === 'string' ? keys.find(k => k?.kid === payload.kid) : undefined
  if (!entry) return community('licença assinada por uma chave desconhecida')
  if (revoked.kids.includes(entry.kid)) return community('licença revogada')
  if (typeof entry.ed25519 !== 'string' || typeof entry.mldsa65 !== 'string' || !PEM.test(entry.ed25519) || !PEM.test(entry.mldsa65)) {
    return community('chave pública do fabricante inválida')
  }
  const message = licenceMessage(body)
  // Both checks always run: a malformed second signature must not hide a failed first one, nor the reverse.
  let edOk = false
  try { edOk = edSig.length === SIG_BYTES.ed25519 && verify(null, message, keyOfType(entry.ed25519, 'ed25519'), edSig) } catch { edOk = false }
  let pqOk = false
  if (pqAvailable) {
    try { pqOk = pqSig.length === SIG_BYTES.mldsa65 && verify(null, message, keyOfType(entry.mldsa65, 'ml-dsa-65'), pqSig) } catch { pqOk = false }
  }
  const pqShapeOk = pqSig.length === SIG_BYTES.mldsa65
  if (!edOk || !pqShapeOk || (pqAvailable && !pqOk)) return community('assinatura da licença inválida')
  if (!pqAvailable && requirePq) return community('verificação pós-quântica exigida e indisponível neste Node')

  if (payload.v !== 2 || payload.aud !== LICENCE_AUD) return community('licença com versão ou audiência desconhecida')
  if (typeof payload.jti !== 'string' || !/^[A-Za-z0-9_-]{22,64}$/.test(payload.jti)) return community('licença sem identificador válido')
  if (revoked.licences.includes(payload.jti)) return community('licença revogada')
  if (typeof payload.edition !== 'string' || !Object.hasOwn(EDITIONS, payload.edition) || payload.edition === 'community') return community('licença com versão ou edição desconhecida')
  const projects = cap(payload.projects ?? null)
  const agents = cap(payload.agents ?? null)
  if (projects === undefined || agents === undefined) return community('licença com limites inválidos')
  const expMs = stamp(payload.exp)
  if (Number.isNaN(expMs)) return community('licença com validade inválida')
  if (payload.nbf !== undefined && payload.nbf !== null) {
    const nbfMs = stamp(payload.nbf)
    if (Number.isNaN(nbfMs)) return community('licença com início inválido')
    if (now < nbfMs) return community(`licença só vale a partir de ${payload.nbf.slice(0, 10)}`)
  }
  if (now > expMs + GRACE_DAYS * DAY) return community(`licença vencida em ${payload.exp.slice(0, 10)}`)
  const extra = Array.isArray(payload.features) ? payload.features.filter(f => typeof f === 'string' && /^[a-z0-9_]{1,40}$/.test(f)).slice(0, MAX_FEATURES) : []
  return {
    edition: payload.edition,
    label: EDITIONS[payload.edition].label,
    licensee: typeof payload.sub === 'string' ? payload.sub.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200) : null,
    projects,
    agents,
    features: [...new Set([...EDITIONS[payload.edition].features, ...extra])],
    expires: payload.exp,
    grace: now > expMs,
    problem: null,
    pq: pqAvailable,
    pqNote: pqAvailable ? null : PQ_NOTE,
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
    pq: edition.pq ?? null, pqNote: edition.pqNote ?? null,
    limits: { projects: edition.projects, agents: edition.agents },
    usage: { projects: tenants.length, agents: tenants.reduce((n, t) => n + agentCount(t.draft), 0) },
  }
}
