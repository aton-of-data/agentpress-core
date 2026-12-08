/**
 * The product identity, from `config/product.yaml`: its display name, the slug
 * of its own client (`home`), its machine name (`service`) and its language. Loaded and
 * validated once; a generated product (`pnpm create:product`) changes this one
 * file and keeps the platform.
 *
 * The file is found like `config/providers.yaml`: `PRESS_PRODUCT_FILE`, then
 * the working directory, then the repository this module lives in.
 *
 * @module
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as yaml from 'js-yaml'
import { LOCALES } from './i18n.js'

const SLUG = /^[a-z0-9][a-z0-9-]{1,40}$/
const KEYS = ['name', 'home', 'service', 'language', 'timezone']
const isZone = v => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return typeof v === 'string' && !!v } catch { return false } }
/** The languages a product (and its clients) may speak. */
export const LANGUAGES = Object.freeze(Object.keys(LOCALES))

/**
 * Check a parsed product file.
 * @returns {string[]} problems; empty means valid
 */
export function productProblems(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['o arquivo precisa ser um objeto com name, home e service']
  const p = []
  const extra = Object.keys(raw).filter(k => !KEYS.includes(k))
  if (extra.length) p.push(`chaves desconhecidas: ${extra.join(', ')}`)
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 60) p.push('name: texto de 1 a 60 caracteres')
  if (!SLUG.test(String(raw.home ?? ''))) p.push('home: slug do cliente do produto ([a-z0-9-], 2 a 41 caracteres)')
  if (!SLUG.test(String(raw.service ?? ''))) p.push('service: nome de máquina ([a-z0-9-], 2 a 41 caracteres)')
  if (raw.language !== undefined && !LANGUAGES.includes(raw.language)) p.push(`language: um de ${LANGUAGES.join(', ')} (padrão pt-BR)`)
  if (raw.timezone !== undefined && !isZone(raw.timezone)) p.push('timezone: fuso IANA, como America/Sao_Paulo (padrão UTC)')
  return p
}

function locate() {
  const rel = 'config/product.yaml'
  const candidates = [process.env.PRESS_PRODUCT_FILE, rel, fileURLToPath(new URL(`../../../${rel}`, import.meta.url))].filter(Boolean).map(f => resolve(f))
  return candidates.find(f => existsSync(f)) ?? candidates[0]
}

/** Read and validate a product file. Throws with the path and every problem. */
export function loadProduct(file = locate()) {
  let raw
  try { raw = yaml.load(readFileSync(file, 'utf8')) } catch (e) { throw new Error(`product: não consegui ler ${file} (${e?.message ?? e})`) }
  const problems = productProblems(raw)
  if (problems.length) throw new Error(`product: ${file} inválido: ${problems.join('; ')}`)
  return Object.freeze({ name: raw.name.trim(), home: raw.home, service: raw.service, language: raw.language ?? 'pt-BR', timezone: raw.timezone ?? 'UTC', adminEmail: `admin@${raw.service}.local` })
}

/** @type {Readonly<{ name: string, home: string, service: string, language: string, timezone: string, adminEmail: string }>} */
export const PRODUCT = loadProduct()

/** The platform release this checkout is (packages/core/package.json). */
export const PLATFORM_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

/** True for the product's own client (`home` in config/product.yaml). */
export const isHome = slug => slug === PRODUCT.home
