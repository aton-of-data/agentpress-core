import { fold } from '../../packages/core/src/sdk.js'

/**
 * Closed plays and answer contracts, both driven by settings.
 *
 * Settings are written by a client and applied to public messages, so nothing in
 * them is ever compiled as a regular expression: phrases are folded words matched
 * on word boundaries, and every list and string is capped.
 */

export const LIMITS = { plays: 60, reply: 600, groups: 12, phrases: 24, none: 32, phrase: 80, rules: 20, rewrite: 120, id: 60, message: 240 }

/** A pasted contact, or a request for a human, belongs to the model and its tools. */
const YIELD = new RegExp([
  '@', '\\d[\\d\\s().-]{7,}\\d',
  '\\bfalar com (uma |um )?(pessoa|humano|atendente)\\b', '\\bquero (falar com )?(uma |um )?(pessoa|humano)\\b',
  '\\b(talk|speak|chat) (to|with) (a |an |the )?(person|human|agent|someone)\\b', '\\b(real|live) (person|human|agent)\\b',
  '\\bhablar con (una |un )?(persona|humano|agente)\\b',
].join('|'), 'i')

const TOKEN = /[\p{L}\p{N}]+|[¿¡]/gu

const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : [])
const str = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : '')

/** Folded tokens with their offsets in the folded text. */
function tokenize(text) {
  const f = fold(text)
  return { f, tokens: [...f.matchAll(TOKEN)].map(m => ({ w: m[0], at: m.index, end: m.index + m[0].length })) }
}

/** "a b*": words in order; a trailing `*` lets the last word be a prefix. */
function phrase(raw) {
  const s = str(raw, LIMITS.phrase)
  if (!s) return null
  const words = (fold(s).match(TOKEN) ?? [])
  return words.length ? { words, prefix: s.endsWith('*') } : null
}

const phrases = (raw, max) => list(raw, max).map(phrase).filter(Boolean)

/** Every position where the phrase starts, as [firstTokenIndex, lastTokenIndex]. */
function* find(p, tokens) {
  const n = p.words.length
  for (let i = 0; i + n <= tokens.length; i++) {
    let ok = true
    for (let j = 0; j < n && ok; j++) {
      const w = tokens[i + j].w
      ok = j === n - 1 && p.prefix ? w.startsWith(p.words[j]) : w === p.words[j]
    }
    if (ok) yield [i, i + n - 1]
  }
}

const has = (p, tokens) => !find(p, tokens).next().done

/**
 * @typedef {{ id: string, all: object[][], none: object[], starts: object[], reply: string }} Play
 * @param {unknown} raw  `[{ id, all: [["a","b"],["c"]], none: ["x"], starts: ["hmm"], reply }]`
 * @returns {Play[]}
 */
export function compilePlays(raw) {
  const out = []
  for (const [i, p] of list(raw, LIMITS.plays).entries()) {
    if (!p || typeof p !== 'object') continue
    const reply = str(p.reply, LIMITS.reply)
    const all = list(p.all, LIMITS.groups).map(g => phrases(typeof g === 'string' ? [g] : g, LIMITS.phrases))
    const starts = phrases(p.starts, LIMITS.phrases)
    // A play with no condition would answer everything.
    if (!reply || all.some(g => !g.length) || (!all.length && !starts.length)) continue
    out.push({ id: str(p.id, LIMITS.id) || `play-${i + 1}`, all, none: phrases(p.none, LIMITS.none), starts, reply })
  }
  return out
}

const cache = new WeakMap()
const playsOf = raw => {
  if (!raw || typeof raw !== 'object') return []
  if (!cache.has(raw)) cache.set(raw, compilePlays(raw))
  return cache.get(raw)
}

/**
 * First play whose groups all hit and none of whose `none` phrases appear.
 * No play for a long message, a contact, or a request for a human.
 * @param {string} message
 * @param {unknown} plays  the `plays` setting, as stored
 * @returns {{ id: string, text: string } | null}
 */
export function matchPlay(message, plays) {
  const msg = String(message ?? '').trim()
  if (!msg || msg.length > LIMITS.message || YIELD.test(msg)) return null
  const { f, tokens } = tokenize(msg)
  // Starting with a word, not with punctuation or an emoji.
  const lead = /^\s*[\p{L}\p{N}¿¡]/u.test(f)
  for (const play of playsOf(plays)) {
    if (play.starts.length && !(lead && play.starts.some(p => [...find(p, tokens)].some(([a]) => a === 0)))) continue
    if (!play.all.every(g => g.some(p => has(p, tokens)))) continue
    if (play.none.some(p => has(p, tokens))) continue
    return { id: play.id, text: play.reply }
  }
  return null
}

const words = text => (String(text ?? '').match(/[\p{L}\p{N}][\p{L}\p{N}'’@.\-]*/gu) ?? []).length

/**
 * Drop an opening such as "Entendi," or "Great question,". `openings` are folded
 * phrases and need punctuation after them; the rest of the sentence stays.
 * @param {string} text
 * @param {unknown} openings
 */
export function stripOpening(text, openings) {
  const raw = String(text ?? '')
  const ps = phrases(openings, LIMITS.rules * 3)
  if (!ps.length) return raw
  const lead = raw.match(/^[^\p{L}\p{N}]*/u)[0].length
  // Fold word by word from the lead, so offsets in the original stay known.
  const m = [...raw.slice(lead).matchAll(/[\p{L}\p{N}]+/gu)]
  const words = m.map(x => fold(x[0]))
  let best
  for (const p of ps) {
    const n = p.words.length
    if (words.length < n || !p.words.every((w, i) => words[i] === w)) continue
    const end = lead + m[n - 1].index + m[n - 1][0].length
    const tail = raw.slice(end).match(/^\s*[!,.:]+\s*/)
    if (tail && (!best || end + tail[0].length > best)) best = end + tail[0].length
  }
  if (best === undefined) return raw
  const rest = raw.slice(best).trim()
  if (rest.length < 12) return raw
  return rest.charAt(0).toLocaleUpperCase('pt-BR') + rest.slice(1)
}

/**
 * Replace a phrase, matched without accents or case, with literal text. A match
 * that starts with a capital keeps the capital.
 * @param {string} text
 * @param {unknown} rules  `[{ from, to }]`
 */
export function rewritePhrases(text, rules) {
  let out = String(text ?? '')
  for (const r of list(rules, LIMITS.rules)) {
    const from = phrase(r?.from)
    const to = str(r?.to, LIMITS.rewrite)
    if (!from || !to) continue
    const spans = []
    // Offsets are in the original text: fold each token on its own.
    const toks = [...out.matchAll(/[\p{L}\p{N}]+|[¿¡]/gu)].map(m => ({ w: fold(m[0]), at: m.index, end: m.index + m[0].length }))
    let next = 0
    for (const [a, b] of find({ ...from, prefix: false }, toks)) {
      if (toks[a].at < next) continue
      let joined = true
      for (let k = a; k < b; k++) if (!/^\s+$/.test(out.slice(toks[k].end, toks[k + 1].at))) joined = false
      if (!joined) continue
      spans.push([toks[a].at, toks[b].end])
      next = toks[b].end
    }
    for (const [s, e] of spans.reverse()) {
      const cap = out[s] !== out[s].toLowerCase()
      out = out.slice(0, s) + (cap ? to.charAt(0).toLocaleUpperCase('pt-BR') + to.slice(1) : to) + out.slice(e)
    }
  }
  return out
}

/** Is a team/verb pair present: `before` then `after`, on one line and one sentence, at most `within` characters apart. */
function near(rule, text) {
  const { f, tokens } = tokenize(text)
  const before = phrases(rule.before, LIMITS.phrases)
  const after = phrases(rule.after, LIMITS.phrases)
  const within = Math.min(Math.max(Number(rule.within) || 0, 0), 400)
  const ends = before.flatMap(p => [...find(p, tokens)].map(([, b]) => tokens[b].end))
  const starts = after.flatMap(p => [...find(p, tokens)].map(([a]) => tokens[a].at))
  return ends.some(e => starts.some(s => s >= e && s - e <= within && !/[.\n]/.test(f.slice(e, s))))
}

/** Does the text already say what `present` demands? Any rule satisfied is enough. */
function present(rules, text) {
  const { tokens } = tokenize(text)
  return list(rules, LIMITS.rules).some(r => {
    if (!r || typeof r !== 'object') return false
    if (Array.isArray(r.any)) return phrases(r.any, 40).some(p => has(p, tokens))
    return Array.isArray(r.before) && Array.isArray(r.after) && near(r, text)
  })
}

const anyIn = (raw, text, max = LIMITS.phrases) => {
  const { tokens } = tokenize(text)
  return phrases(raw, max).some(p => has(p, tokens))
}

const endsSentence = text => /[.!?…]$/.test(text.trim())
const count = (v, dflt) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v, 5000) : dflt)

/**
 * Voice and the promised clause, with no model call.
 * @param {string} message  what the customer wrote
 * @param {string} reply    the model's answer
 * @param {{ openings?: unknown, rewrites?: unknown, contact_line?: any, promise?: any }} cfg
 */
export function enforceContracts(message, reply, cfg = {}) {
  let text = rewritePhrases(stripOpening(reply, cfg.openings), cfg.rewrites)
  if (!text) return text
  const user = String(message ?? '')

  const c = cfg.contact_line
  const line = c && typeof c === 'object' ? str(c.text, LIMITS.rewrite) : ''
  if (line && /@/.test(user) && !anyIn(c.unless, text) && words(text) <= count(c.max_words, 55) && text.length <= count(c.max_chars, 419)) {
    text = `${text.trim()}${endsSentence(text) ? ' ' : '. '}${line}`
  }

  const p = cfg.promise
  const clause = p && typeof p === 'object' ? str(p.add, LIMITS.rewrite) : ''
  if (!clause || !anyIn(p.when, user, 40) || anyIn(p.unless, user) || present(p.present, text)) return text
  if (words(text) > count(p.max_words, 48) || text.length > count(p.max_chars, 420)) return text
  // Keep the question as the last beat. A clause after it reads as a second ending.
  const q = text.match(/^([\s\S]*?)(\s*[^.?!]*\?\s*)$/)
  if (q && q[1].trim()) return `${q[1].trim()} ${clause} ${q[2].trim()}`
  return `${text.trim()}${endsSentence(text) ? ' ' : '. '}${clause}`
}
