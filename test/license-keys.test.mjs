import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomInt } from 'node:crypto'
import { readLicense, SIG_BYTES, GRACE_DAYS } from '../packages/core/src/edition.js'
import { keyId } from '../packages/core/src/checkin.js'
import { PQ, testKeyring, signTestLicence } from './helpers-licence.mjs'

const ring = testKeyring()
const keys = ring.keys
const DAY = 86_400_000
const noPq = { pqAvailable: false }
const swap = (key, i, value) => { const p = key.split('.'); p[i] = value; return p.join('.') }
const b64 = buf => buf.toString('base64url')

test('Node 24.7 and newer must have ML-DSA-65, so the ML-DSA tests cannot be skipped there by accident', () => {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major > 24 || (major === 24 && minor >= 7)) assert.equal(PQ, true)
})

test('a valid hybrid key is accepted and reports pq', { skip: !PQ && 'ML-DSA-65 needs Node 24.7+' }, () => {
  const e = readLicense(signTestLicence({ projects: 7 }, ring), { keys })
  assert.equal(e.edition, 'enterprise')
  assert.equal(e.projects, 7)
  assert.equal(e.pq, true)
  assert.equal(e.pqNote, null)
  assert.equal(e.problem, null)
})

test('without ML-DSA the key is accepted on Ed25519 alone, with a note, unless pq is required', () => {
  const key = signTestLicence({}, ring)
  const e = readLicense(key, { keys, ...noPq })
  assert.equal(e.edition, 'enterprise')
  assert.equal(e.pq, false)
  assert.match(e.pqNote, /Node 24/)
  const strict = readLicense(key, { keys, requirePq: true, ...noPq })
  assert.equal(strict.edition, 'community')
  assert.match(strict.problem, /pós-quântica/)
  process.env.PRESS_LICENSE_REQUIRE_PQ = '1'
  try { assert.equal(readLicense(key, { keys, ...noPq }).edition, 'community') } finally { delete process.env.PRESS_LICENSE_REQUIRE_PQ }
  // the Ed25519 signature is still mandatory
  assert.match(readLicense(signTestLicence({}, ring, { edSig: randomBytes(64) }), { keys, ...noPq }).problem, /assinatura/)
})

test('a tampered payload is refused', () => {
  const key = signTestLicence({ projects: 5 }, ring)
  const body = Buffer.from(key.split('.')[1], 'base64url').toString().replace('"projects":5', '"projects":9')
  const e = readLicense(swap(key, 1, b64(Buffer.from(body))), { keys, ...noPq })
  assert.equal(e.edition, 'community')
  assert.match(e.problem, /assinatura/)
})

test('signatures cannot be moved between two licences', () => {
  const a = signTestLicence({ sub: 'A' }, ring)
  const b = signTestLicence({ sub: 'B' }, ring)
  assert.match(readLicense(swap(a, 2, b.split('.')[2]), { keys, ...noPq }).problem, /assinatura/)
  if (PQ) assert.match(readLicense(swap(a, 3, b.split('.')[3]), { keys }).problem, /assinatura/)
})

test('a truncated, garbage or wrong-size ML-DSA signature is refused whatever the runtime', () => {
  const key = signTestLicence({}, ring)
  const short = readLicense(swap(key, 3, b64(randomBytes(100))), { keys, ...noPq })
  assert.equal(short.edition, 'community')
  assert.match(short.problem, /assinatura/)
  assert.match(readLicense(swap(key, 3, 'x'), { keys }).problem, /assinatura|formato/)
  assert.match(readLicense(swap(key, 3, b64(randomBytes(SIG_BYTES.mldsa65 + 1))), { keys }).problem, /assinatura/)
})

test('a garbage ML-DSA signature of the right size fails where ML-DSA exists, even with a valid Ed25519', { skip: !PQ && 'ML-DSA-65 needs Node 24.7+' }, () => {
  const e = readLicense(signTestLicence({}, ring, { pqSig: randomBytes(SIG_BYTES.mldsa65) }), { keys })
  assert.equal(e.edition, 'community')
  assert.match(e.problem, /assinatura/)
  const other = testKeyring()
  assert.match(readLicense(signTestLicence({}, ring, { pq: other.pq }), { keys }).problem, /assinatura/)
})

test('an unknown kid, a revoked kid and a revoked licence are refused', () => {
  assert.match(readLicense(signTestLicence({}, ring, { kid: 'vk-other' }), { keys, ...noPq }).problem, /chave desconhecida/)
  assert.match(readLicense(signTestLicence({}, ring), { keys, ...noPq, revokedKids: ['vk-test'] }).problem, /revogada/)
  const key = signTestLicence({}, ring)
  const jti = JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).jti
  assert.match(readLicense(key, { keys, ...noPq, revokedLicences: [jti] }).problem, /revogada/)
  assert.equal(readLicense(key, { keys, ...noPq, revokedLicences: ['other'] }).edition, 'enterprise')
})

test('a wrong audience, version or missing id is refused', () => {
  assert.match(readLicense(signTestLicence({ aud: 'someone-else' }, ring), { keys, ...noPq }).problem, /audiência/)
  assert.match(readLicense(signTestLicence({ v: 1 }, ring), { keys, ...noPq }).problem, /versão/)
  assert.match(readLicense(signTestLicence({ jti: undefined }, ring), { keys, ...noPq }).problem, /identificador/)
  assert.match(readLicense(signTestLicence({ exp: undefined }, ring), { keys, ...noPq }).problem, /validade/)
})

test('the old apl1 format is refused', () => {
  const e = readLicense('apl1.eyJ2IjoxfQ.AAAA', { keys })
  assert.equal(e.edition, 'community')
  assert.match(e.problem, /formato desconhecido/)
})

test('an oversize key is refused', () => {
  assert.match(readLicense(`apl2.${'a'.repeat(17_000)}.b.c`, { keys }).problem, /longa demais/)
})

test('nbf in the future, then exp with grace', () => {
  const now = Date.parse('2027-06-01T00:00:00Z')
  const nbf = '2027-07-01T00:00:00.000Z'
  const exp = '2027-12-31T23:59:59.000Z'
  const key = signTestLicence({ nbf, exp }, ring)
  const early = readLicense(key, { keys, now, ...noPq })
  assert.equal(early.edition, 'community')
  assert.match(early.problem, /a partir de 2027-07-01/)
  assert.equal(readLicense(key, { keys, now: Date.parse(nbf) + DAY, ...noPq }).edition, 'enterprise')
  const late = readLicense(key, { keys, now: Date.parse(exp) + DAY, ...noPq })
  assert.equal(late.edition, 'enterprise')
  assert.equal(late.grace, true)
  assert.match(readLicense(key, { keys, now: Date.parse(exp) + (GRACE_DAYS + 1) * DAY, ...noPq }).problem, /vencida/)
  assert.match(readLicense(signTestLicence({ nbf: 'nope' }, ring), { keys, ...noPq }).problem, /início/)
})

const rnd = n => randomInt(0, n)
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

test('readLicense never throws and accepts nothing but the real key on fuzzed and mutated input', () => {
  const real = signTestLicence({}, ring)
  const parts = real.split('.')
  // Without ML-DSA only the first three parts are checked (the documented downgrade); with it all four.
  const same = input => {
    const p = input.trim().split('.')
    return p.length === 4 && p.slice(0, PQ ? 4 : 3).every((x, i) => x === parts[i])
  }
  const alphabet = 'abcXYZ019-_.=+/ \n\0'
  const rand = n => Array.from({ length: n }, () => alphabet[rnd(alphabet.length)]).join('')
  const mutate = () => {
    const i = rnd(real.length)
    const c = real[i] === '.' ? '.' : B64[rnd(B64.length)]
    const kind = rnd(4)
    if (kind === 0) return real.slice(0, i) + c + real.slice(i + 1)
    if (kind === 1) return real.slice(0, i) + real.slice(i + 1)
    if (kind === 2) return real.slice(0, i) + c + real.slice(i)
    return real.slice(0, i)
  }
  let n = 0
  const check = input => {
    n++
    const e = readLicense(input, { keys })
    if (e.edition === 'enterprise') assert.ok(same(input), 'a fuzzed string was accepted')
  }
  for (let i = 0; i < 1500; i++) {
    const s = rand(rnd(60))
    for (const input of [s, `apl2.${s}`, `apl2.${s}.${s}.${s}`, swap(real, 1, s), swap(real, 2, s), swap(real, 3, s), real.slice(0, rnd(real.length)), mutate(), mutate()]) check(input)
  }
  assert.ok(n > 10_000)
  for (const odd of [null, undefined, 5, {}, [], 'apl2...', 'apl2.e30.AA.AA', { toString() { throw new Error('x') } }, Symbol.iterator.description]) readLicense(odd, { keys })
  readLicense(signTestLicence({}, ring), { keys: [{ kid: 'vk-test', ed25519: 5, mldsa65: null }] })
  readLicense(signTestLicence({}, ring), { keys: 'nope' })
  for (const o of [{ now: NaN }, { now: Infinity }, { now: -1e308 }, { now: 'x' }, { keys: null }, { revokedKids: null }]) readLicense(real, { keys, ...o })
  const payloads = [null, [], 'x', 1, { kid: 5 }, { kid: 'vk-test', projects: 'x' }, { kid: 'vk-test', features: 'x' }]
  for (const p of payloads) readLicense(`apl2.${b64(Buffer.from(JSON.stringify(p)))}.AA.AA`, { keys })
  readLicense(`apl2.${b64(Buffer.from('['.repeat(8000)))}.AA.AA`, { keys })
})

test('a non-canonical base64url spelling of a valid key is refused (one licence, one string)', () => {
  const key = signTestLicence({}, ring)
  for (const i of [1, 2]) {
    const part = key.split('.')[i]
    const last = B64.indexOf(part.at(-1))
    // another final character that decodes to the same bytes: only the unused low bits differ
    const alt = [...B64].find(c => c !== part.at(-1) && Buffer.from(part.slice(0, -1) + c, 'base64url').equals(Buffer.from(part, 'base64url')))
    if (i === 2) assert.ok(alt && last >= 0, 'the Ed25519 signature has spare bits')
    if (!alt) continue
    const e = readLicense(swap(key, i, part.slice(0, -1) + alt), { keys, ...noPq })
    assert.equal(e.edition, 'community')
    assert.match(e.problem, /formato desconhecido/)
  }
  assert.equal(readLicense(key, { keys, ...noPq }).edition, 'enterprise')
  const p = key.split('.')
  assert.equal(readLicense(`${p[0]}.${p[1]}=.${p[2]}.${p[3]}`, { keys, ...noPq }).edition, 'community')
  assert.equal(readLicense(`${p[0]}.${p[1]}A.${p[2]}.${p[3]}`, { keys, ...noPq }).edition, 'community')
  assert.equal(readLicense(`  ${key}\n`, { keys, ...noPq }).edition, 'enterprise', 'surrounding whitespace from a paste is fine')
})

test('a bad clock never turns an expired or future key into a valid one', () => {
  const key = signTestLicence({ nbf: '2099-01-01T00:00:00.000Z', exp: '2020-01-01T00:00:00.000Z' }, ring)
  for (const now of [NaN, Infinity, -Infinity, 'x', {}]) assert.equal(readLicense(key, { keys, now, ...noPq }).edition, 'community')
  const ok = signTestLicence({}, ring)
  assert.match(readLicense(ok, { keys, now: NaN, ...noPq }).problem, /relógio/)
  assert.equal(readLicense(ok, { keys, now: -8.64e15, ...noPq }).edition, 'enterprise')
  assert.equal(readLicense(signTestLicence({ exp: '+275760-09-13T00:00:00.000Z' }, ring), { keys, now: 8.64e15, ...noPq }).edition, 'community')
})

test('dates must be UTC ISO stamps: nothing depends on the host time zone', () => {
  for (const exp of ['2099-12-31', '2099-12-31T23:59:59', '2099-12-31T23:59:59+02:00', 'Dec 31 2099', '12/31/2099', '4102444800000', 20991231, null, '']) {
    const e = readLicense(signTestLicence({ exp }, ring), { keys, ...noPq })
    assert.equal(e.edition, 'community', String(exp))
    assert.match(e.problem, /validade/)
  }
  assert.match(readLicense(signTestLicence({ nbf: '2000-01-01T00:00:00' }, ring), { keys, ...noPq }).problem, /início/)
  assert.match(readLicense(signTestLicence({ nbf: 946684800000 }, ring), { keys, ...noPq }).problem, /início/)
  assert.equal(readLicense(signTestLicence({ exp: '2099-12-31T23:59:59Z' }, ring), { keys, ...noPq }).edition, 'enterprise')
})

test('a licence for the community edition, odd caps or odd features cannot lift anything', () => {
  assert.match(readLicense(signTestLicence({ edition: 'community', projects: null, agents: null }, ring), { keys, ...noPq }).problem, /edição/)
  for (const edition of ['__proto__', 'constructor', 'toString', 5, null, ['enterprise']]) {
    assert.match(readLicense(signTestLicence({ edition }, ring), { keys, ...noPq }).problem, /edição/, String(edition))
  }
  for (const projects of [1.5, -1, '5', 1e300, true, [], {}]) {
    assert.match(readLicense(signTestLicence({ projects }, ring), { keys, ...noPq }).problem ?? '', /limites/, String(projects))
  }
  const many = Array.from({ length: 500 }, (_, i) => `f${i}`)
  assert.ok(readLicense(signTestLicence({ features: many }, ring), { keys, ...noPq }).features.length <= 4 + 32)
  assert.equal(readLicense(signTestLicence({ sub: 'A\u0000\nB' }, ring), { keys, ...noPq }).licensee, 'A  B')
})

test('prototype keys in the payload or the keyring change nothing', () => {
  const evil = `{"v":2,"kid":"vk-test","__proto__":{"edition":"enterprise","features":["x"],"polluted":true},"constructor":{"prototype":{"polluted":true}}}`
  readLicense(`apl2.${b64(Buffer.from(evil))}.AA.AA`, { keys })
  assert.equal({}.polluted, undefined)
  assert.equal(Object.prototype.edition, undefined)
  // a signed payload whose only claims come through __proto__ is not a licence
  const body = Buffer.from(`{"kid":"vk-test","__proto__":{"v":2,"aud":"agentpress-core","edition":"enterprise","jti":"${'a'.repeat(22)}","exp":"2099-01-01T00:00:00.000Z"}}`)
  const real = signTestLicence({}, ring).split('.')
  assert.equal(readLicense(`apl2.${b64(body)}.${real[2]}.${real[3]}`, { keys, ...noPq }).edition, 'community')
  for (const kid of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.match(readLicense(signTestLicence({}, ring, { kid }), { keys, ...noPq }).problem, /chave desconhecida/, kid)
  }
  assert.equal({}.polluted, undefined)
})

test('a keyring entry of the wrong key type is refused', () => {
  const rsa = generateKeyPairSync('x25519').publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const bad = [{ ...keys[0], ed25519: rsa }]
  const e = readLicense(signTestLicence({}, ring), { keys: bad, ...noPq })
  assert.equal(e.edition, 'community')
  assert.match(e.problem, /assinatura/)
})

test('PRESS_LICENSE_REQUIRE_PQ fails closed: any value but an explicit off turns it on', () => {
  const key = signTestLicence({}, ring)
  const was = process.env.PRESS_LICENSE_REQUIRE_PQ
  try {
    for (const v of ['1', 'true', 'TRUE', 'yes', 'on', ' 1 ', 'enabled']) {
      process.env.PRESS_LICENSE_REQUIRE_PQ = v
      assert.equal(readLicense(key, { keys, ...noPq }).edition, 'community', v)
    }
    for (const v of ['', '0', 'false', 'off', 'no']) {
      process.env.PRESS_LICENSE_REQUIRE_PQ = v
      assert.equal(readLicense(key, { keys, ...noPq }).edition, 'enterprise', v)
    }
    delete process.env.PRESS_LICENSE_REQUIRE_PQ
    assert.equal(readLicense(key, { keys, ...noPq }).edition, 'enterprise')
  } finally { if (was === undefined) delete process.env.PRESS_LICENSE_REQUIRE_PQ; else process.env.PRESS_LICENSE_REQUIRE_PQ = was }
})

test('on a runtime with ML-DSA the default path always verifies it', { skip: !PQ && 'ML-DSA-65 needs Node 24.7+' }, () => {
  const key = signTestLicence({}, ring, { pqSig: randomBytes(SIG_BYTES.mldsa65) })
  assert.equal(readLicense(key, { keys }).edition, 'community')
  assert.equal(readLicense(key, { keys, pqAvailable: undefined }).edition, 'community')
})

test('keyId is stable per licence and derived from kid and jti', () => {
  const key = signTestLicence({}, ring)
  assert.match(keyId(key), /^[0-9a-f]{16}$/)
  assert.equal(keyId(key), keyId(swap(key, 2, 'other')))
  assert.notEqual(keyId(key), keyId(signTestLicence({}, ring)))
})
