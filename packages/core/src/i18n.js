/**
 * Translations. The source text IS the key, in Portuguese, so code stays
 * readable and a missing translation shows the original instead of a code.
 *
 *   locales/<locale>.json             core, Studio and chat
 *   plugins/<id>/locales/<locale>.json  a plugin's own texts
 *   config/locales/<locale>.json      the product's overrides; wins over both
 *
 * A catalog is flat: { "Salvar": "Save", "{n} cards": "{n} cards" }. `{name}`
 * marks a variable; a translation keeps the same variables.
 * @module
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fill } from './i18n-text.js'

export const SOURCE = 'pt-BR'
export const LOCALES = Object.freeze({ 'pt-BR': 'Português', en: 'English', es: 'Español' })
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..')

/** The supported locale nearest to a tag (`en-GB` → `en`, `pt` → `pt-BR`), or undefined. */
export function matchLocale(tag) {
  const want = String(tag ?? '').trim().toLowerCase()
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(want)) return undefined
  const all = Object.keys(LOCALES)
  return all.find(l => l.toLowerCase() === want) ?? all.find(l => l.split('-')[0] === want.split('-')[0])
}

/** The first supported language of an Accept-Language header, by weight. */
export function acceptLocale(header) {
  return String(header ?? '').slice(0, 300).split(',').slice(0, 12)
    .map((part, i) => { const [tag, q] = part.trim().split(/\s*;\s*q=/); return { tag, q: q === undefined ? 1 : Number(q) || 0, i } })
    .filter(x => x.q > 0).sort((a, b) => b.q - a.q || a.i - b.i).map(x => matchLocale(x.tag)).find(Boolean)
}

/** @returns {Record<string, string>} one validated file; {} when absent */
export function readCatalog(file) {
  if (!existsSync(file)) return {}
  const data = JSON.parse(readFileSync(file, 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${file}: esperado um objeto { texto: tradução }`)
  for (const [k, v] of Object.entries(data)) if (typeof v !== 'string') throw new Error(`${file}: "${k}" precisa ser texto`)
  return data
}

const VAR = /\{(\w+)\}/g
/** Variables a translation lost or invented, per source text. */
export function catalogProblems(catalog) {
  const vars = s => [...new Set([...s.matchAll(VAR)].map(m => m[1]))].sort().join()
  return Object.entries(catalog).filter(([k, v]) => !v.trim() || vars(k) !== vars(v)).map(([k]) => k)
}

const cache = new Map()
/** Core, then plugins, then the product's overrides. Read once per process. */
export function catalogFor(locale, root = ROOT) {
  const key = `${root}|${locale}`
  if (!cache.has(key)) {
    const plugins = existsSync(join(root, 'plugins')) ? readdirSync(join(root, 'plugins')).sort() : []
    cache.set(key, Object.freeze(Object.assign(Object.create(null),
      ...(locale === SOURCE ? [] : [readCatalog(join(root, 'locales', `${locale}.json`)), ...plugins.map(id => readCatalog(join(root, 'plugins', id, 'locales', `${locale}.json`)))]),
      readCatalog(join(root, 'config/locales', `${locale}.json`)))))
  }
  return cache.get(key)
}

/** @returns {(source: string, vars?: object) => string} */
export function translator(locale, catalog = catalogFor(matchLocale(locale) ?? SOURCE)) {
  return (source, vars) => fill((Object.hasOwn(catalog, source) && catalog[source]) || source, vars)
}

export { translateMessage, translateText, compile, fill, isPattern } from './i18n-text.js'
