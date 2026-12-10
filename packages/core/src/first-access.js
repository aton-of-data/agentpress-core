/**
 * First access: the person who deployed creates the platform admin in Studio,
 * with a one-time setup code (`PRESS_SETUP_CODE`, set by `agentpress setup`)
 * instead of an e-mail and password put in the environment.
 *
 * It is open only while all three hold: a code is set, nobody has a password
 * yet, and `setup_done` is not recorded. Creating the admin records
 * `setup_done` first (an atomic claim), so the code works once even when two
 * requests arrive together, and never again, even if it stays in the
 * environment.
 * @module
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { hashPassword, passwordProblem } from './password.js'

export const SETUP_DONE = 'setup_done'
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/

const fail = (status, message) => Object.assign(new Error(message), { status })
const digest = v => createHash('sha256').update(String(v)).digest()
/** Constant-time comparison of two secrets of any length. */
export const sameSecret = (a, b) => timingSafeEqual(digest(a), digest(b))

/** @returns {Promise<{ needsAdmin: boolean, codeConfigured: boolean, open: boolean }>} */
export async function firstAccessStatus(store, env = process.env) {
  const codeConfigured = String(env.PRESS_SETUP_CODE ?? '').length >= 8
  const needsAdmin = !store.getSetting(SETUP_DONE, null) && !await store.anyPassword()
  return { needsAdmin, codeConfigured, open: needsAdmin && codeConfigured }
}

/**
 * Create the first platform admin. Throws errors with `.status` (403 wrong code, 409 closed, 400/422 input).
 * @returns {Promise<{ id: string }>}
 */
export async function completeFirstAccess(store, { code, name, email, password }, env = process.env) {
  const st = await firstAccessStatus(store, env)
  if (!st.open) throw fail(409, st.needsAdmin ? 'o primeiro acesso não está configurado nesta instalação (falta PRESS_SETUP_CODE)' : 'o primeiro acesso já foi feito; entre com seu e-mail e senha')
  if (!sameSecret(code ?? '', env.PRESS_SETUP_CODE)) throw fail(403, 'código de primeiro acesso inválido')
  const mail = String(email ?? '').trim().toLowerCase()
  if (!EMAIL.test(mail)) throw fail(400, 'e-mail inválido')
  const problem = passwordProblem(password)
  if (problem) throw fail(400, problem)
  const hash = await hashPassword(password)
  // Only one request may spend the code, even when two arrive together.
  if (!await store.claimSetting(SETUP_DONE, { at: new Date().toISOString() })) throw fail(409, 'o primeiro acesso já foi feito; entre com seu e-mail e senha')
  try {
    const id = await store.upsertUser({ email: mail, name: String(name ?? '').trim().slice(0, 120) || mail, globalRole: 'platform_admin' })
    await store.setPasswordHash(id, hash)
    await store.revokeUserTokens(id)
    return { id }
  } catch (e) {
    await store.deleteSetting(SETUP_DONE).catch(() => {})
    throw e
  }
}
