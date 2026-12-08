#!/usr/bin/env node
// Licence keys for the paid editions (see packages/core/src/edition.js).
//
//   node scripts/license.mjs keygen --out ~/.agentpress/license-private.pem
//   node scripts/license.mjs sign --key ~/.agentpress/license-private.pem \
//     --edition enterprise --sub "Example Ltd" --projects 25 --agents 200 --exp 2027-12-31
//
// The private key never goes in this repository. Keep it in a password
// manager or a secrets store; whoever holds it can issue licences.
import { generateKeyPairSync, createPrivateKey, sign } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** @returns {{ publicKey: string, privateKey: string }} PEM strings */
export function generateKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }
}

/**
 * @param {{ edition: string, sub?: string, projects?: number | null, agents?: number | null, features?: string[], exp?: string }} claims
 * @param {string} privateKeyPem
 * @returns {string} `apl1.<payload>.<signature>`
 */
export function signLicense(claims, privateKeyPem) {
  const payload = Buffer.from(JSON.stringify({ v: 1, iat: new Date().toISOString(), ...claims }), 'utf8')
  const sig = sign(null, payload, createPrivateKey(privateKeyPem))
  return `apl1.${payload.toString('base64url')}.${sig.toString('base64url')}`
}

function args(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? true : argv[++i]
  }
  return out
}

const limit = v => (v === undefined || v === 'unlimited' ? null : Number.parseInt(v, 10))

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [cmd, ...rest] = process.argv.slice(2)
  const a = args(rest)
  if (cmd === 'keygen') {
    if (!a.out || a.out === true) { console.error('usage: license.mjs keygen --out <private.pem>'); process.exit(2) }
    if (existsSync(a.out)) { console.error(`${a.out} exists; refusing to overwrite a private key`); process.exit(1) }
    const { publicKey, privateKey } = generateKeys()
    writeFileSync(a.out, privateKey, { mode: 0o600 })
    console.log(`private key written to ${a.out} (mode 600). Do not commit it.\n`)
    console.log('Paste this public key into VENDOR_PUBLIC_KEY in packages/core/src/edition.js:\n')
    console.log(publicKey)
  } else if (cmd === 'sign') {
    if (!a.key || !a.edition) { console.error('usage: license.mjs sign --key <private.pem> --edition enterprise [--sub name] [--projects n|unlimited] [--agents n|unlimited] [--features a,b] [--exp YYYY-MM-DD]'); process.exit(2) }
    if (a.projects === undefined || a.agents === undefined) { console.error('--projects and --agents are required (a number or "unlimited"): a key never lifts a cap by omission'); process.exit(2) }
    const claims = { edition: a.edition, sub: a.sub === true ? undefined : a.sub, projects: limit(a.projects), agents: limit(a.agents) }
    if (a.features && a.features !== true) claims.features = String(a.features).split(',').map(s => s.trim()).filter(Boolean)
    if (a.exp && a.exp !== true) claims.exp = new Date(`${a.exp}T23:59:59Z`).toISOString()
    for (const k of ['projects', 'agents']) if (claims[k] !== null && !(Number.isInteger(claims[k]) && claims[k] >= 0)) { console.error(`--${k}: a whole number or "unlimited"`); process.exit(2) }
    console.log(signLicense(claims, readFileSync(a.key, 'utf8')))
  } else {
    console.error('usage: license.mjs keygen|sign …')
    process.exit(2)
  }
}
