// In-memory test keyrings and licences for format v2 (nothing is written to disk). Real ML-DSA-65 when this Node has it; otherwise the
// second signature is random bytes of the right size and tests that need a real one skip.
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { LICENCE_AUD, SIG_BYTES, licenceMessage, supportsMlDsa } from '../packages/core/src/edition.js'

export const PQ = supportsMlDsa()
const spki = k => k.export({ type: 'spki', format: 'pem' }).toString()

/** @returns {{ kid: string, keys: any[], ed: import('node:crypto').KeyObject, pq: import('node:crypto').KeyObject | null }} */
export function testKeyring(kid = 'vk-test') {
  const ed = generateKeyPairSync('ed25519')
  const pq = PQ ? generateKeyPairSync('ml-dsa-65') : null
  const entry = { kid, ed25519: spki(ed.publicKey), mldsa65: pq ? spki(pq.publicKey) : spki(ed.publicKey) }
  return { kid, keys: [entry], ed: ed.privateKey, pq: pq?.privateKey ?? null }
}

/**
 * @param {object} claims payload fields; an `undefined` value removes a default
 * @param {ReturnType<typeof testKeyring>} ring
 * @param {{ kid?: string, pqSig?: Buffer, edSig?: Buffer, ed?: any, pq?: any }} [o]
 */
export function signTestLicence(claims = {}, ring, o = {}) {
  const payload = Buffer.from(JSON.stringify({
    v: 2, kid: o.kid ?? ring.kid, jti: randomBytes(16).toString('base64url'), aud: LICENCE_AUD,
    edition: 'enterprise', sub: 'Example Ltd', projects: null, agents: null,
    iat: new Date().toISOString(), exp: new Date(Date.now() + 365 * 86_400_000).toISOString(), ...claims,
  }), 'utf8')
  const message = licenceMessage(payload)
  const edSig = o.edSig ?? sign(null, message, o.ed ?? ring.ed)
  const pqKey = o.pq ?? ring.pq
  const pqSig = o.pqSig ?? (pqKey ? sign(null, message, pqKey) : randomBytes(SIG_BYTES.mldsa65))
  return `apl2.${payload.toString('base64url')}.${edSig.toString('base64url')}.${pqSig.toString('base64url')}`
}
