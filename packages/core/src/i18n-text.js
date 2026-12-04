/**
 * The translation engine, pure and import-free: the Node host and the browser
 * (Studio, chat) load this same file, so a text translates the same on both.
 *
 * A catalog is flat: `{ "Salvar": "Save", "Olá, {0}!": "Hi, {0}!" }`. The source
 * text is the key; `{name}` or `{0}` marks a value. Keys with values become
 * patterns, matched by their fixed pieces in order (indexOf, no regular
 * expression), so a value of any size cannot make a match slow.
 * @module
 */

const VAR = /\{(\w+)\}/g
const HAS_VAR = /\{\w+\}/
const MAX_TEXT = 2000
const MEMO_MAX = 5000
const own = (o, k) => Object.hasOwn(o, k)
/** A non-empty translation of `key`, else undefined. */
const hit = (catalog, key) => (own(catalog, key) && catalog[key] ? catalog[key] : undefined)

/** Put values into `{name}` holes. A hole without a value stays as written. */
export function fill(text, vars) {
  return vars ? text.replace(VAR, (m, k) => (own(vars, k) ? String(vars[k] ?? '') : m)) : text
}

/**
 * Whether a key with values is a pattern: enough fixed text to be sure of what
 * it matches (6 characters, or 3 letters as in "há {0} h"), and no two values
 * side by side, which would be ambiguous.
 */
export function isPattern(key) {
  if (!HAS_VAR.test(key) || /\}\s*\{/.test(key)) return false
  const fixed = key.replace(VAR, '').trim()
  return fixed.length >= 6 || (fixed.match(/\p{L}/gu) ?? []).length >= 3
}

const cache = new WeakMap()
/**

 * Index the patterns of a catalog (see isPattern). The one with most
 * fixed text is the most specific, so it is tried first. Buckets by the first
 * characters (or last, when the key starts with a value) keep a lookup to a
 * handful of candidates among thousands of keys.
 */
export function compile(catalog) {
  let c = cache.get(catalog)
  if (c) return c
  const head = new Map()
  const tail = new Map()
  const loose = []
  const add = (map, k, p) => { const l = map.get(k); l ? l.push(p) : map.set(k, [p]) }
  Object.keys(catalog).filter(k => catalog[k] && isPattern(k))
    .sort((a, b) => b.replace(VAR, '').length - a.replace(VAR, '').length)
    .forEach((k, rank) => {
      const parts = k.split(VAR).filter((_, i) => i % 2 === 0)
      const names = [...k.matchAll(VAR)].map(m => m[1])
      const p = { k, rank, names, parts, first: parts[0], last: parts.at(-1) }
      if (p.first) add(head, p.first.length > 1 ? p.first.slice(0, 2) : p.first, p)
      else if (p.last) add(tail, p.last.at(-1), p)
      else loose.push(p)
    })
  c = { head, tail, loose, memo: new Map(), anyPattern: head.size + tail.size + loose.length > 0 }
  cache.set(catalog, c)
  return c
}

/** Values of `p` in `text`, or undefined. Fixed pieces are found left to right: linear, never backtracking. */
function capture(p, text) {
  const { parts } = p
  if (!text.startsWith(parts[0]) || !text.endsWith(p.last) || text.length < parts[0].length + p.last.length) return undefined
  const end = text.length - p.last.length
  const values = []
  let pos = parts[0].length
  for (let i = 1; i < parts.length - 1; i++) {
    const at = text.indexOf(parts[i], pos)
    if (at < 0 || at + parts[i].length > end) return undefined
    values.push(text.slice(pos, at))
    pos = at + parts[i].length
  }
  values.push(text.slice(pos, end))
  return values
}

/** The pattern a text matches, with its values, or undefined. */
function matchPattern(text, catalog) {
  const c = compile(catalog)
  if (!c.anyPattern) return undefined
  const found = []
  for (const list of [c.head.get(text.slice(0, 2)), c.head.get(text.slice(0, 1)), c.tail.get(text.at(-1)), c.loose]) if (list) found.push(...list)
  if (found.length > 1) found.sort((a, b) => a.rank - b.rank)
  for (const p of found) {
    const values = capture(p, text)
    if (values) return { p, values }
  }
  return undefined
}

/**
 * Translate a message already built, such as an error thrown deep in the core
 * ("limite de 5 passos…"). Exact text first, then the entries with values;
 * what the values held is kept as it was.
 * @param {unknown} message
 * @param {Record<string, string>} catalog
 */
export function translateMessage(message, catalog) {
  const text = String(message ?? '')
  const exact = hit(catalog, text)
  if (exact !== undefined) return exact
  if (text.length > MAX_TEXT) return text
  const m = matchPattern(text, catalog)
  return m ? fill(catalog[m.p.k], Object.fromEntries(m.p.names.map((n, i) => [n, m.values[i]]))) : text
}

/**
 * Translate what a screen shows: a text node, an attribute. Leading and
 * trailing space is kept, inner space is collapsed to look the text up (the
 * source of a template has line breaks), then exact, then patterns. A value
 * inside a pattern is translated only if it is itself a whole catalog text
 * ("{0} cards" with "ativo"); anything else a person wrote stays as written.
 * An untranslated text comes back as it came, byte for byte.
 * @param {string} text
 * @param {Record<string, string>} catalog
 */
/**
 * A text with no entry of its own, put together from ones that have: "baixa · 20",
 * "34 versões", "clientes:". A comma list only when every part is known.
 */
function pieces(core, catalog) {
  if (core.length > 400) return undefined
  if (core.includes(' · ')) {
    const out = core.split(' · ').map(p => translateText(p, catalog)).join(' · ')
    return out === core ? undefined : out
  }
  const end = /^(.+?)\s?([:.…→·]|\(\d+%\))$/.exec(core)
  if (end && hit(catalog, end[1]) !== undefined) return core.replace(end[1], () => hit(catalog, end[1]))
  const count = /^([\d.,]+%?|v\d+|·) (.+)$/.exec(core) ?? undefined
  if (count && hit(catalog, count[2]) !== undefined) return `${count[1]} ${hit(catalog, count[2])}`
  const tail = /^(.+) ([\d.,]+%?|v\d+)$/.exec(core)
  if (tail && hit(catalog, tail[1]) !== undefined) return `${hit(catalog, tail[1])} ${tail[2]}`
  const list = core.split(', ')
  if (list.length > 1 && list.every(p => hit(catalog, p) !== undefined)) return list.map(p => hit(catalog, p)).join(', ')
  return undefined
}

export function translateText(text, catalog) {
  if (typeof text !== 'string' || !text) return text
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)
  const core = m[2].replace(/\s+/g, ' ')
  if (!core) return text
  const memo = compile(catalog).memo
  let out = memo.get(core)
  if (out === undefined) {
    out = hit(catalog, core)
    if (out === undefined && core.length <= MAX_TEXT) {
      const f = matchPattern(core, catalog)
      if (f) out = fill(catalog[f.p.k], Object.fromEntries(f.p.names.map((n, i) => [n, hit(catalog, f.values[i].trim()) ?? f.values[i]])))
    }
    out ??= pieces(core, catalog) ?? null
    if (memo.size >= MEMO_MAX) memo.clear()
    memo.set(core, out)
  }
  return out === null || out === core ? text : m[1] + out + m[3]
}
