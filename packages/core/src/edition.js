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
 * the holder of the private keys can sign licences this build accepts.
 * `vk-2026a` sha256 fingerprint (both SPKI DER, Ed25519 first):
 * 04b15294053b4ee1fa4e2970ab8b05b9a8c605be2ecdec512e54c9b231451a7f
 * @type {ReadonlyArray<Readonly<{ kid: string, ed25519: string, mldsa65: string }>>}
 */
export const VENDOR_KEYS = Object.freeze([
  Object.freeze({
    kid: 'vk-2026a',
    ed25519: `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAxponj9tf0XUgJt6N8ysFsNgVS1WVsljKob0FsFtNQAk=
-----END PUBLIC KEY-----
`,
    mldsa65: `-----BEGIN PUBLIC KEY-----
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
/1Ayhj6p
-----END PUBLIC KEY-----
`,
  }),
])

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
