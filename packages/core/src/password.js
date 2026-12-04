/**
 * Password hashing for Studio sign-in (e-mail + password). scrypt from
 * node:crypto, no dependency. Format: scrypt$N$r$p$salt$hash (base64url).
 * @module
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCb)
const N = 2 ** 15, R = 8, P = 1, KEYLEN = 32
const MAXMEM = 64 * 1024 * 1024

export const MIN_PASSWORD = 10

/** @returns {string|undefined} why the password is not acceptable. */
export function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) return `a senha precisa de pelo menos ${MIN_PASSWORD} caracteres`
  if (pw.length > 256) return 'senha longa demais'
  return undefined
}

export async function hashPassword(pw) {
  const salt = randomBytes(16)
  const key = await scrypt(pw.normalize('NFKC'), salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM })
  return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join('$')
}

/** Constant-time check. A missing or malformed hash never matches. */
export async function verifyPassword(pw, stored) {
  const [alg, n, r, p, salt, hash] = String(stored ?? '').split('$')
  if (alg !== 'scrypt' || !salt || !hash || typeof pw !== 'string' || pw.length > 256) return false
  const want = Buffer.from(hash, 'base64url')
  const got = await scrypt(pw.normalize('NFKC'), Buffer.from(salt, 'base64url'), want.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: MAXMEM })
  return got.length === want.length && timingSafeEqual(got, want)
}

/** Verified against when the e-mail is unknown, so response time does not reveal which accounts exist. */
export const DUMMY_HASH = ['scrypt', N, R, P, 'A'.repeat(22), 'A'.repeat(43)].join('$')
