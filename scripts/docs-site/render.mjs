// A small, safe Markdown renderer for the documentation website (scripts/docs-site.mjs).
// It covers the subset the repository's own pages use: headings, paragraphs, emphasis, code,
// links, images, lists (nested, tasks), tables, fenced code, blockquotes and alerts, rules,
// <details>. Everything it does not know is escaped, never passed through.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/** Escape text for HTML, entities included. */
export const esc = s => String(s).replace(/[&<>"']/g, c => ESC[c])
/** Escape text but keep valid entities such as &amp; or &#8212; as the author wrote them. */
const escText = s => String(s).replace(/&(?!#?\w+;)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rarr: '→', larr: '←' }
/** Plain text of an HTML fragment. */
export function htmlToText(html) {
  return String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' '
      }
      return ENTITIES[e.toLowerCase()] ?? m
    })
    .replace(/\s+/g, ' ')
    .trim()
}

/** GitHub-compatible heading id: lower case, punctuation removed, spaces to hyphens, accents kept. */
export function slugify(text) {
  return String(text).toLowerCase().trim().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-')
}

/**
 * A URL that may appear in href or src. Returns null for anything with a scheme other than
 * http, https, mailto or tel (javascript:, data:, vbscript:, file: ...).
 */
export function safeUrl(url) {
  const raw = String(url ?? '').trim()
  if (!raw) return null
  const flat = raw.replace(/[\u0000- \u007f-\u009f]/g, '')
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(flat)
  if (scheme && !['http', 'https', 'mailto', 'tel'].includes(scheme[1].toLowerCase())) return null
  if (/^\/\//.test(flat)) return null
  return raw
}

// ---------------------------------------------------------------- syntax colours

const JS_KEYWORDS = 'const|let|var|function|return|if|else|for|while|import|export|from|default|async|await|new|class|extends|throw|try|catch|finally|switch|case|break|continue|typeof|of|in|null|undefined|true|false|this'
const RULES = {
  js: [
    ['c', String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`],
    ['s', String.raw`'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|` + '`(?:\\\\.|[^`\\\\])*`'],
    ['n', String.raw`\b\d[\d_]*(?:\.\d+)?\b`],
    ['k', String.raw`\b(?:${JS_KEYWORDS})\b`],
  ],
  json: [
    ['k', String.raw`"(?:\\.|[^"\\\n])*"(?=\s*:)`],
    ['s', String.raw`"(?:\\.|[^"\\\n])*"`],
    ['n', String.raw`-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b`],
    ['c', String.raw`\b(?:true|false|null)\b`],
  ],
  sh: [
    ['c', String.raw`(?<![^\s])#[^\n]*`],
    ['s', String.raw`'[^'\n]*'|"(?:\\.|[^"\\\n])*"`],
    ['n', String.raw`\$\{?[A-Za-z_]\w*\}?`],
    ['k', String.raw`(?<=\s|^)--?[A-Za-z][\w-]*`],
  ],
  yaml: [
    ['c', String.raw`(?<![^\s])#[^\n]*`],
    ['k', String.raw`(?<=^[ \t-]*)[\w./"'-]+(?=:(?:\s|$))`],
    ['s', String.raw`'[^'\n]*'|"(?:\\.|[^"\\\n])*"`],
    ['n', String.raw`\b\d+(?:\.\d+)?\b`],
    ['c', String.raw`\b(?:true|false|null)\b`],
  ],
}
const LANG_ALIAS = { js: 'js', javascript: 'js', mjs: 'js', cjs: 'js', ts: 'js', typescript: 'js', jsx: 'js', json: 'json', jsonc: 'json', bash: 'sh', sh: 'sh', shell: 'sh', zsh: 'sh', console: 'sh', yaml: 'yaml', yml: 'yaml' }
const COMPILED = {}
const TOKEN_CLASS = { c: 'tok-c', s: 'tok-s', n: 'tok-n', k: 'tok-k' }

/** Code as escaped HTML with colour spans for the languages above; other languages stay plain. */
export function highlight(lang, code) {
  const key = LANG_ALIAS[String(lang || '').toLowerCase()]
  if (!key) return esc(code)
  const names = RULES[key].map(([name]) => name)
  COMPILED[key] ??= new RegExp(RULES[key].map(([, src], i) => `(?<g${i}>${src})`).join('|'), key === 'yaml' ? 'gm' : 'g')
  const re = COMPILED[key]
  let out = ''
  let last = 0
  for (const m of code.matchAll(re)) {
    if (m[0] === '') continue
    const idx = names.findIndex((_, i) => m.groups[`g${i}`] !== undefined)
    out += esc(code.slice(last, m.index)) + `<span class="${TOKEN_CLASS[names[idx]]}">${esc(m[0])}</span>`
    last = m.index + m[0].length
  }
  return out + esc(code.slice(last))
}

// ---------------------------------------------------------------- inline

const INLINE_TAGS = new Set(['details', 'summary', 'kbd', 'sub', 'sup', 'br', 'mark', 'b', 'i', 'em', 'strong', 'abbr'])
const SPECIAL = /[\\`!\[<*_~&\n]|https?:\/\//g
const PUNCT = /[!-/:-@[-`{-~]/

/** Index of the `]` that closes the `[` at `i`, skipping code spans and escapes; -1 if none. */
function matchBracket(s, i) {
  let depth = 0
  for (let j = i; j < s.length; j++) {
    const c = s[j]
    if (c === '\\') { j++; continue }
    if (c === '`') { const m = /^`+/.exec(s.slice(j)); const end = s.indexOf(m[0], j + m[0].length); if (end > 0) j = end + m[0].length - 1; else j += m[0].length - 1; continue }
    if (c === '[') depth++
    else if (c === ']' && --depth === 0) return j
  }
  return -1
}

/** Parse `(url "title")` at `i` (the opening parenthesis). */
function parseDest(s, i) {
  let j = i + 1
  while (s[j] === ' ' || s[j] === '\n') j++
  let url = ''
  if (s[j] === '<') {
    const end = s.indexOf('>', j)
    if (end < 0) return null
    url = s.slice(j + 1, end)
    j = end + 1
  } else {
    let depth = 0
    const start = j
    for (; j < s.length; j++) {
      const c = s[j]
      if (c === '\\') { j++; continue }
      if (c === ' ' || c === '\n') break
      if (c === '(') depth++
      else if (c === ')') { if (depth === 0) break; depth-- }
    }
    url = s.slice(start, j).replace(/\\([()])/g, '$1')
  }
  while (s[j] === ' ' || s[j] === '\n') j++
  let title = ''
  if (s[j] === '"' || s[j] === "'") {
    const q = s[j]
    const end = s.indexOf(q, j + 1)
    if (end < 0) return null
    title = s.slice(j + 1, end)
    j = end + 1
    while (s[j] === ' ') j++
  }
  if (s[j] !== ')') return null
  return { url, title, end: j + 1 }
}

/** Closing delimiter run for an emphasis opener, skipping code spans and escapes. */
function findCloser(s, from, ch, d) {
  for (let j = from; j < s.length; j++) {
    const c = s[j]
    if (c === '\\') { j++; continue }
    if (c === '`') { const m = /^`+/.exec(s.slice(j)); const end = s.indexOf(m[0], j + m[0].length); j = end > 0 ? end + m[0].length - 1 : j + m[0].length - 1; continue }
    if (c !== ch) continue
    let k = j
    while (s[k] === ch) k++
    const run = k - j
    const prev = s[j - 1]
    const next = s[k]
    const closes = run >= d && prev !== undefined && !/\s/.test(prev) && (ch !== '_' || !next || !/[\p{L}\p{N}]/u.test(next))
    if (closes) return { index: j + run - d, run }
    j = k - 1
  }
  return null
}

/**
 * Inline Markdown to HTML.
 * @param {string} s
 * @param {{ rewriteLink?: Function, rewriteImage?: Function }} ctx
 */
export function renderInline(s, ctx = {}) {
  let out = ''
  let i = 0
  const n = s.length
  while (i < n) {
    SPECIAL.lastIndex = i
    const m = SPECIAL.exec(s)
    const at = m ? m.index : n
    if (at > i) { out += escText(s.slice(i, at)); i = at }
    if (i >= n) break
    const c = s[i]
    if (c === '\n') {
      const hard = / {2,}$/.test(out)
      out = out.replace(/ +$/, '') + (hard ? '<br>\n' : '\n')
      i++
    } else if (c === '\\') {
      const next = s[i + 1]
      if (next === '\n') { out += '<br>\n'; i += 2 } else if (next && PUNCT.test(next)) { out += escText(next); i += 2 } else { out += '\\'; i++ }
    } else if (c === '`') {
      const run = /^`+/.exec(s.slice(i))[0]
      const end = s.indexOf(run, i + run.length)
      let close = end
      while (close > 0 && s[close + run.length] === '`') close = s.indexOf(run, close + run.length + 1)
      if (close < 0) { out += run; i += run.length } else {
        let code = s.slice(i + run.length, close).replace(/\n/g, ' ')
        if (/^ .* $/.test(code) && code.trim()) code = code.slice(1, -1)
        out += `<code>${esc(code)}</code>`
        i = close + run.length
      }
    } else if (c === '!' && s[i + 1] === '[') {
      const close = matchBracket(s, i + 1)
      const dest = close > 0 && s[close + 1] === '(' ? parseDest(s, close + 1) : null
      if (!dest) { out += '!'; i++; continue }
      const alt = htmlToText(renderInline(s.slice(i + 2, close), ctx))
      const src = safeUrl(dest.url) && (ctx.rewriteImage ? ctx.rewriteImage(dest.url) : dest.url)
      out += src
        ? `<img src="${esc(src)}" alt="${esc(alt)}"${dest.title ? ` title="${esc(dest.title)}"` : ''} loading="lazy" decoding="async">`
        : `<span class="blocked-image">${esc(alt)}</span>`
      i = dest.end
    } else if (c === '[') {
      const close = matchBracket(s, i)
      const dest = close > 0 && s[close + 1] === '(' ? parseDest(s, close + 1) : null
      if (!dest) { out += '['; i++; continue }
      const inner = renderInline(s.slice(i + 1, close), ctx)
      const ok = safeUrl(dest.url)
      const link = ok ? (ctx.rewriteLink ? ctx.rewriteLink(dest.url) : { href: dest.url }) : null
      if (link?.href) {
        const external = /^https?:\/\//i.test(link.href)
        out += `<a href="${esc(link.href)}"${dest.title ? ` title="${esc(dest.title)}"` : ''}${external ? ' rel="noopener"' : ''}>${inner}</a>`
      } else out += `<span class="blocked-link" title="link removed">${inner}</span>`
      i = dest.end
    } else if (c === '<') {
      const rest = s.slice(i)
      let a
      if ((a = /^<(https?:\/\/[^\s<>]+)>/.exec(rest))) {
        const link = ctx.rewriteLink ? ctx.rewriteLink(a[1]) : { href: a[1] }
        out += `<a href="${esc(link?.href ?? a[1])}" rel="noopener">${esc(a[1])}</a>`
        i += a[0].length
      } else if ((a = /^<([^\s<>@]+@[^\s<>]+\.[^\s<>]+)>/.exec(rest))) {
        out += `<a href="mailto:${esc(a[1])}">${esc(a[1])}</a>`
        i += a[0].length
      } else if ((a = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)(\s+open)?\s*(\/?)>/.exec(rest)) && INLINE_TAGS.has(a[2].toLowerCase()) && !(a[3] && a[2].toLowerCase() !== 'details')) {
        const tag = a[2].toLowerCase()
        out += tag === 'br' ? '<br>' : `<${a[1]}${tag}${a[3] ? ' open' : ''}>`
        i += a[0].length
      } else if (/^<!--[\s\S]*?-->/.test(rest)) {
        i += /^<!--[\s\S]*?-->/.exec(rest)[0].length
      } else { out += '&lt;'; i++ }
    } else if (c === '&') {
      const e = /^&(#?\w+);/.exec(s.slice(i))
      if (e) { out += e[0]; i += e[0].length } else { out += '&amp;'; i++ }
    } else if (c === '~') {
      if (s[i + 1] === '~') {
        const end = findCloser(s, i + 2, '~', 2)
        if (end && end.index > i + 2) { out += `<del>${renderInline(s.slice(i + 2, end.index), ctx)}</del>`; i = end.index + 2 } else { out += '~~'; i += 2 }
      } else { out += '~'; i++ }
    } else if (c === '*' || c === '_') {
      let k = i
      while (s[k] === c) k++
      const run = k - i
      const next = s[k]
      const prev = s[i - 1]
      const canOpen = next !== undefined && !/\s/.test(next) && (c !== '_' || !prev || !/[\p{L}\p{N}]/u.test(prev))
      const d = Math.min(run, 3)
      const close = canOpen ? findCloser(s, i + d, c, d) : null
      if (close && close.index > i + d - 1 && s.slice(i + d, close.index).trim()) {
        const inner = renderInline(s.slice(i + d, close.index), ctx)
        out += d === 1 ? `<em>${inner}</em>` : d === 2 ? `<strong>${inner}</strong>` : `<em><strong>${inner}</strong></em>`
        i = close.index + d
      } else { out += c.repeat(run); i = k }
    } else {
      // bare URL
      const prev = s[i - 1]
      if (prev && /[\p{L}\p{N}]/u.test(prev)) { out += escText(m[0]); i += m[0].length; continue }
      let end = i
      while (end < n && !/[\s<]/.test(s[end])) end++
      let url = s.slice(i, end)
      const trail = /[.,;:!?'"*_~)\]]+$/.exec(url)
      if (trail) {
        let cut = trail[0]
        // keep a closing parenthesis that balances one inside the URL
        if (cut[0] === ')' && (url.match(/\(/g) || []).length > (url.match(/\)/g) || []).length - cut.length + 1) cut = cut.slice(1)
        url = url.slice(0, url.length - cut.length)
        end = i + url.length
      }
      if (url.length > 8) {
        const link = ctx.rewriteLink ? ctx.rewriteLink(url) : { href: url }
        out += `<a href="${esc(link?.href ?? url)}" rel="noopener">${escText(url)}</a>`
      } else out += escText(url)
      i = end
    }
  }
  return out
}

// ---------------------------------------------------------------- blocks

const RE = {
  fence: /^( {0,3})(`{3,}|~{3,})\s*([^`]*?)\s*$/,
  heading: /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/,
  hr: /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/,
  list: /^( *)([-*+]|\d{1,9}[.)])( +|$)(.*)$/,
  quote: /^ {0,3}>/,
  tableSep: /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/,
  htmlBlock: /^\s*<\/?(details|summary)(\s[^>]*)?>/i,
  comment: /^\s*<!--/,
}
const indentOf = line => /^ */.exec(line)[0].length

function splitRow(line) {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1)
  const cells = []
  let cur = ''
  for (let i = 0; i < row.length; i++) {
    if (row[i] === '\\' && row[i + 1] === '|') { cur += '|'; i++ } else if (row[i] === '|') { cells.push(cur.trim()); cur = '' } else cur += row[i]
  }
  cells.push(cur.trim())
  return cells
}

const startsBlock = (line, next) => RE.fence.test(line) || RE.heading.test(line) || RE.hr.test(line) || RE.quote.test(line) ||
  RE.htmlBlock.test(line) || RE.comment.test(line) || /^ {0,3}([-*+]|1[.)])( +\S)/.test(line) ||
  (line.includes('|') && next !== undefined && RE.tableSep.test(next) && next.includes('-') && splitRow(line).length === splitRow(next).length)

/** @returns {object[]} block tokens */
export function parseBlocks(lines) {
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    let m
    if ((m = RE.fence.exec(line))) {
      const [, indent, fence, info] = m
      const body = []
      i++
      const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`)
      while (i < lines.length && !close.test(lines[i])) {
        body.push(lines[i].replace(new RegExp(`^ {0,${indent.length}}`), ''))
        i++
      }
      i++
      out.push({ type: 'code', lang: info.split(/\s+/)[0] || '', text: body.join('\n') })
    } else if (RE.comment.test(line)) {
      while (i < lines.length && !lines[i].includes('-->')) i++
      i++
    } else if (RE.htmlBlock.test(line)) {
      out.push({ type: 'html', text: line.trim() })
      i++
    } else if ((m = RE.heading.exec(line))) {
      out.push({ type: 'heading', level: m[1].length, text: (m[2] ?? '').trim() })
      i++
    } else if (RE.hr.test(line)) {
      out.push({ type: 'hr' })
      i++
    } else if (RE.quote.test(line)) {
      const body = []
      while (i < lines.length && lines[i].trim()) {
        if (RE.quote.test(lines[i])) body.push(lines[i].replace(/^ {0,3}> ?/, ''))
        else if (!startsBlock(lines[i], lines[i + 1]) && body.length) body.push(lines[i])
        else break
        i++
      }
      out.push({ type: 'quote', children: parseBlocks(body) })
    } else if (line.includes('|') && lines[i + 1] !== undefined && RE.tableSep.test(lines[i + 1]) && lines[i + 1].includes('-') && splitRow(line).length === splitRow(lines[i + 1]).length) {
      const head = splitRow(line)
      const align = splitRow(lines[i + 1]).map(c => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''))
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { rows.push(splitRow(lines[i])); i++ }
      out.push({ type: 'table', head, align, rows })
    } else if ((m = RE.list.exec(line)) && !RE.hr.test(line)) {
      const res = parseList(lines, i)
      out.push(res.token)
      i = res.next
    } else {
      const body = [line.replace(/^\s+/, '')]
      i++
      while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) { body.push(lines[i].replace(/^\s+/, '')); i++ }
      out.push({ type: 'para', text: body.join('\n').replace(/\s+$/, '') })
    }
  }
  return out
}

function parseList(lines, start) {
  const first = RE.list.exec(lines[start])
  const baseIndent = first[1].length
  const ordered = /\d/.test(first[2])
  const bullet = first[2].slice(-1)
  const items = []
  let loose = false
  let i = start
  while (i < lines.length) {
    const m = RE.list.exec(lines[i])
    if (!m || RE.hr.test(lines[i]) || m[1].length > baseIndent + 3 || /\d/.test(m[2]) !== ordered || (!ordered && m[2] !== first[2]) || (ordered && m[2].slice(-1) !== bullet)) break
    const spaces = m[3].length
    const contentIndent = m[1].length + m[2].length + (m[4] === '' || spaces > 4 ? 1 : spaces)
    const body = [m[4]]
    i++
    let inFence = /^\s*(`{3,}|~{3,})/.test(m[4])
    while (i < lines.length) {
      const l = lines[i]
      if (!l.trim()) {
        let j = i
        while (j < lines.length && !lines[j].trim()) j++
        if (j < lines.length && (inFence || indentOf(lines[j]) >= contentIndent)) {
          for (let k = i; k < j; k++) body.push('')
          i = j
          continue
        }
        break
      }
      if (indentOf(l) >= contentIndent) {
        const text = l.slice(contentIndent)
        if (/^\s*(`{3,}|~{3,})/.test(text)) inFence = !inFence
        body.push(text)
        i++
      } else if (!inFence && body[body.length - 1].trim() && !RE.list.test(l) && !startsBlock(l, lines[i + 1])) {
        body.push(l.trim())
        i++
      } else break
    }
    let children = parseBlocks(body)
    let task = null
    const head = children[0]
    if (head?.type === 'para') {
      const t = /^\[([ xX])\]\s+/.exec(head.text)
      if (t) { task = t[1] !== ' '; head.text = head.text.slice(t[0].length) }
    }
    items.push({ task, children })
    // a blank line between this item and the next item of the same list makes the list loose
    let j = i
    while (j < lines.length && !lines[j].trim()) j++
    const nm = j < lines.length ? RE.list.exec(lines[j]) : null
    if (nm && j > i && nm[1].length <= baseIndent + 3 && /\d/.test(nm[2]) === ordered) { loose = true; i = j } else if (j > i) break
  }
  return { token: { type: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items, loose }, next: i }
}

const ALERTS = { note: 'note', nota: 'note', tip: 'tip', dica: 'tip', important: 'important', warning: 'warning', caution: 'warning', draft: 'warning', attention: 'warning', aviso: 'warning' }
const ALERT_TITLES = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning' }

/**
 * Render Markdown.
 * @param {string} source
 * @param {{ rewriteLink?: (href: string) => ({href: string}|null), rewriteImage?: (src: string) => (string|null),
 *   mermaid?: { url: string, integrity: string } | null }} [ctx]
 * @returns {{ html: string, headings: {level:number,id:string,text:string}[], title: string, description: string, text: string, hasMermaid: boolean }}
 */
export function renderMarkdown(source, ctx = {}) {
  const tokens = parseBlocks(String(source).replace(/\r\n?/g, '\n').replace(/^﻿/, '').split('\n'))
  const headings = []
  const used = new Map()
  let hasMermaid = false
  let description = ''
  let firstH1 = ''
  const inline = t => renderInline(t, ctx)

  const uniqueId = text => {
    const base = slugify(text) || 'section'
    const n = used.get(base)
    used.set(base, (n ?? 0) + 1)
    if (n === undefined) return base
    let id = `${base}-${n}`
    while (used.has(id)) id = `${id}-1`
    used.set(id, 1)
    return id
  }

  const renderList = (tok, children) => {
    const tag = tok.ordered ? 'ol' : 'ul'
    const attrs = tok.ordered && tok.start !== 1 ? ` start="${tok.start}"` : ''
    const hasTask = tok.items.some(it => it.task !== null)
    const items = tok.items.map(it => {
      const box = it.task === null ? '' : `<input type="checkbox" disabled${it.task ? ' checked' : ''} aria-label="${it.task ? 'done' : 'not done'}"> `
      return `<li${it.task === null ? '' : ' class="task"'}>${box}${children(it.children, !tok.loose)}</li>`
    })
    return `<${tag}${attrs}${hasTask ? ' class="task-list"' : ''}>\n${items.join('\n')}\n</${tag}>`
  }

  const render = (list, tight) => {
    let html = ''
    for (const tok of list) {
      switch (tok.type) {
        case 'heading': {
          const text = htmlToText(inline(tok.text))
          const id = uniqueId(text)
          if (tok.level === 1 && !firstH1) firstH1 = text
          if (tok.level >= 2 && tok.level <= 4) headings.push({ level: tok.level, id, text })
          html += `<h${tok.level} id="${esc(id)}">${inline(tok.text)}<a class="anchor" href="#${esc(id)}" aria-label="Permalink to this heading">#</a></h${tok.level}>\n`
          break
        }
        case 'para': {
          const inner = inline(tok.text)
          if (!description) {
            const plain = htmlToText(inner)
            if (plain.length >= 40 && !/^<img/.test(inner) && !/^(Other languages|Em português|En español)/i.test(plain)) description = plain
          }
          html += tight ? `${inner}\n` : `<p>${inner}</p>\n`
          break
        }
        case 'code': {
          const lang = tok.lang.replace(/[^\w+-]/g, '')
          if (lang === 'mermaid' && ctx.mermaid?.url) {
            hasMermaid = true
            html += `<pre class="mermaid">${esc(tok.text)}</pre>\n`
          } else if (lang === 'mermaid') {
            html += `<figure class="diagram-src"><figcaption>Diagram source (Mermaid). GitHub draws it on the page in the repository.</figcaption><div class="code-block" data-lang="mermaid"><pre><code class="language-mermaid">${esc(tok.text)}</code></pre></div></figure>\n`
          } else {
            html += `<div class="code-block"${lang ? ` data-lang="${esc(lang)}"` : ''}><pre><code${lang ? ` class="language-${esc(lang)}"` : ''}>${highlight(lang, tok.text)}</code></pre></div>\n`
          }
          break
        }
        case 'hr': html += '<hr>\n'; break
        case 'html': {
          const t = tok.text
          const sum = /^<summary(?:\s[^>]*)?>([\s\S]*?)(?:<\/summary>)?$/i.exec(t)
          if (sum) html += `<summary>${inline(sum[1])}</summary>\n`
          else if (/^<\/summary>/i.test(t)) html += '</summary>\n'
          else if (/^<\/details>/i.test(t)) html += '</details>\n'
          else html += /^<details[^>]*\sopen\b/i.test(t) ? '<details open>\n' : '<details>\n'
          break
        }
        case 'quote': {
          let kind = ''
          let title = ''
          const first = tok.children[0]
          if (first?.type === 'para') {
            let a = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\n?/i.exec(first.text)
            if (a) { kind = ALERTS[a[1].toLowerCase()]; title = ALERT_TITLES[kind]; first.text = first.text.slice(a[0].length) } else if ((a = /^\*\*([A-Za-zÀ-ÿ]+)/.exec(first.text)) && ALERTS[a[1].toLowerCase()]) kind = ALERTS[a[1].toLowerCase()]
          }
          const body = render(tok.children, false)
          html += kind
            ? `<aside class="callout callout-${kind}" role="note">${title ? `<p class="callout-title">${title}</p>` : ''}\n${body}</aside>\n`
            : `<blockquote>\n${body}</blockquote>\n`
          break
        }
        case 'list': html += renderList(tok, render) + '\n'; break
        case 'table': {
          const cell = (t, k, tag) => `<${tag}${tok.align[k] ? ` class="align-${tok.align[k]}"` : ''}>${inline(t)}</${tag}>`
          html += `<div class="table-wrap"><table>\n<thead><tr>${tok.head.map((c, k) => cell(c, k, 'th')).join('')}</tr></thead>\n<tbody>\n` +
            tok.rows.map(r => `<tr>${tok.head.map((_, k) => cell(r[k] ?? '', k, 'td')).join('')}</tr>`).join('\n') + '\n</tbody></table></div>\n'
          break
        }
      }
    }
    return html
  }

  const html = render(tokens, false)
  return { html, headings, title: firstH1, description, text: htmlToText(html.replace(/<a class="anchor"[^>]*>#<\/a>/g, '')), hasMermaid }
}
