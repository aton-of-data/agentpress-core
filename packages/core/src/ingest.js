/**
 * Turning sources into chunks: text folding, chunking with overlap, HTML and
 * file extraction, and an egress-checked same-site crawler for URL imports.
 * Pure functions except `fetchPages`, which takes its fetch as an argument.
 *
 * @module
 */

import { PRODUCT } from './product.js'
import { firstElement, htmlTokens, readCapped } from './html.js'
import { createHash } from 'node:crypto'

/** Lowercase, no diacritics: 'Experiência Ação' → 'experiencia acao'. */
export const fold = s => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()

const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'que', 'em', 'um', 'uma', 'para', 'com', 'por', 'os', 'as', 'no', 'na', 'nos', 'nas', 'eu', 'voce', 'qual', 'quais', 'como', 'se', 'ao', 'aos', 'ou', 'e', 'o', 'a', 'é', 'sao', 'tem', 'the', 'and', 'is', 'of', 'to', 'me', 'in', 'on', 'for', 'what', 'how', 'are', 'it', 'an'])

/** Folded content words, stopwords and 1-letter tokens dropped. */
export function searchTerms(text) {
  return [...new Set((fold(text).match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter(t => !STOP.has(t)))].slice(0, 16)
}

export const contentHash = s => createHash('sha256').update(String(s)).digest('hex').slice(0, 32)

/**
 * Split markdown/plain text into chunks of about `size` characters on heading,
 * paragraph and then sentence boundaries, each starting with the last
 * `overlap` characters of the previous one, and carrying the nearest heading
 * so a chunk read alone still says what it is about.
 */
export function chunkText(text, opts) {
  return chunkPieces(text, opts).map(p => p.text)
}

/**
 * {@link chunkText} with each chunk's own text apart: `text` is what is stored
 * and searched, `body` is the same without the heading carried in front of it.
 * Retrieval evals compare bodies to tell a merged or split chunk from a lost one.
 * @returns {{ text: string, body: string }[]}
 */
export function chunkPieces(text, { size = 900, overlap = 120 } = {}) {
  size = Math.min(Math.max(200, size | 0), 4000)
  overlap = Math.min(Math.max(0, overlap | 0), Math.floor(size / 2))
  const src = String(text ?? '').replace(/\r\n?/g, '\n').trim()
  if (!src) return []
  // Units: paragraphs; an oversized paragraph is split on sentences, then hard-wrapped.
  const units = []
  let heading = ''
  for (const block of src.split(/\n\s*\n|\n(?=#{1,4} )/)) {
    const b = block.trim()
    if (!b) continue
    const h = /^(#{1,4}) +(.+)$/m.exec(b)
    if (h && b.startsWith('#')) heading = h[2].trim()
    if (b.length <= size) { units.push({ text: b, heading }); continue }
    let cur = ''
    for (const s of b.split(/(?<=[.!?;:])\s+|\n/)) {
      for (let piece = s; piece; piece = piece.slice(size)) {
        const part = piece.slice(0, size)
        if ((cur + ' ' + part).length > size && cur) { units.push({ text: cur.trim(), heading }); cur = part } else cur = cur ? `${cur} ${part}` : part
        if (piece.length <= size) break
      }
    }
    if (cur.trim()) units.push({ text: cur.trim(), heading })
  }
  const out = []
  let cur = ''
  let curHeading = ''
  const flush = () => {
    if (!cur.trim()) return
    const body = cur.trim()
    // `body` has its whitespace collapsed: long paragraphs are re-joined on sentences with spaces,
    // so a body is compared with the text of other chunkings only up to whitespace.
    out.push({ text: curHeading && !body.startsWith('#') && !body.includes(curHeading) ? `## ${curHeading}\n${body}` : body, body: body.replace(/\s+/g, ' ') })
  }
  for (const u of units) {
    if (cur && (cur + '\n\n' + u.text).length > size) {
      flush()
      const tail = overlap ? cur.slice(-overlap).replace(/^\S*\s/, '') : ''
      cur = tail ? `${tail}\n\n${u.text}` : u.text
      curHeading = u.heading
    } else {
      if (!cur) curHeading = u.heading
      cur = cur ? `${cur}\n\n${u.text}` : u.text
    }
  }
  flush()
  return out
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', copy: '©', reg: '®' }
export const decodeEntities = s => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m }
  return ENTITIES[e.toLowerCase()] ?? m
})

const NOT_CONTENT = ['script', 'style', 'noscript', 'svg', 'nav', 'footer', 'header', 'form', 'iframe', 'template', 'title']
const BLOCK = new Set(['p', 'div', 'tr', 'section', 'li', 'table', 'ul', 'ol'])

/**
 * Readable text of an HTML page as light markdown: headings keep their `#`,
 * list items become `- `, scripts/styles/nav/footer are dropped.
 * @returns {{ title: string, text: string, links: string[] }}
 */
export function htmlToText(html, baseUrl) {
  const page = String(html ?? '')
  const title = decodeEntities((firstElement(page, 'title') ?? '').replace(/\s+/g, ' ').trim())
  const links = []
  if (baseUrl) {
    for (const t of htmlTokens(page)) {
      const href = t.tag === 'a' && !t.close && /\shref\s*=\s*["']([^"'#]+)/i.exec(t.raw)
      if (href) try { links.push(new URL(decodeEntities(href[1]), baseUrl).href) } catch { /* not a URL */ }
    }
  }
  const main = firstElement(page, 'main') ?? firstElement(page, 'article')
  const out = []
  for (const t of htmlTokens(main && main.length > 500 ? main : page, { skip: NOT_CONTENT })) {
    if (t.text !== undefined) out.push(t.text)
    else if (/^h[1-4]$/.test(t.tag)) out.push(t.close ? '\n\n' : `\n\n${'#'.repeat(Number(t.tag[1]))} `)
    else if (t.tag === 'li' && !t.close) out.push('\n- ')
    else if (t.tag === 'br' || (t.close && BLOCK.has(t.tag))) out.push('\n')
    else if (t.close && (t.tag === 'td' || t.tag === 'th')) out.push(' | ')
    else out.push(' ')
  }
  const text = decodeEntities(out.join('')).split('\n').map(l => l.replace(/[ \t\f\v]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').replace(/^\s*-\s*$/gm, '').trim()
  return { title, text, links: [...new Set(links)] }
}

/** Minimal RFC 4180 CSV parser (quotes, escaped quotes, newlines inside quotes). */
export function parseCsv(src) {
  const rows = []
  let row = [], field = '', q = false
  const s = String(src).replace(/^﻿/, '')
  const sep = (s.split('\n')[0].match(/;/g)?.length ?? 0) > (s.split('\n')[0].match(/,/g)?.length ?? 0) ? ';' : ','
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (q) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++ } else if (c === '"') q = false; else field += c
    } else if (c === '"') q = true
    else if (c === sep) { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = '' }
    else field += c
  }
  if (field || row.length) { row.push(field); rows.push(row) }
  return rows.filter(r => r.some(x => x.trim()))
}

/** Text types are read as UTF-8; binary types (PDF, Word) go through `extractBinary`. */
export const TEXT_TYPES = Object.freeze(['.txt', '.md', '.markdown', '.csv', '.json', '.html', '.htm'])
export const BINARY_TYPES = Object.freeze(['.pdf', '.docx'])
export const UPLOAD_TYPES = Object.freeze([...TEXT_TYPES, ...BINARY_TYPES])

export const extOf = name => (/\.[a-z0-9]+$/i.exec(String(name ?? ''))?.[0] ?? '').toLowerCase()

/**
 * Text of a PDF or Word (.docx) file. A PDF without a text layer (a scan)
 * yields nothing: it would need OCR.
 * @param {string} filename @param {Uint8Array} bytes
 * @returns {Promise<{ title: string, text: string }>}
 */
export async function extractBinary(filename, bytes) {
  const name = String(filename ?? 'arquivo').slice(0, 200)
  const ext = extOf(name)
  const base = name.replace(/\.[a-z0-9]+$/i, '')
  if (ext === '.pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf')
    const pdf = await getDocumentProxy(new Uint8Array(bytes))
    const { text } = await extractText(pdf, { mergePages: false })
    const pages = (Array.isArray(text) ? text : [text]).map(t => String(t).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim())
    const out = pages.filter(Boolean).join('\n\n')
    if (!out) throw new Error('o PDF não tem texto selecionável (parece digitalizado/escaneado)')
    return { title: base, text: out }
  }
  if (ext === '.docx') {
    const mammoth = (await import('mammoth')).default
    const { value } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) })
    const h = htmlToText(`<main>${value}</main>`)
    return { title: /^#\s+(.+)$/m.exec(h.text)?.[1]?.trim() || base, text: h.text }
  }
  throw new Error(`tipo de arquivo não suportado (${ext || 'sem extensão'})`)
}

/**
 * Text of an uploaded file. Spreadsheets become one "key: value" block per
 * row, so a row is a self-contained chunk ("Produto: X\nPreço: Y").
 * @returns {{ title: string, text: string }}
 */
export function fileToText(filename, content) {
  const name = String(filename ?? 'arquivo').slice(0, 200)
  const ext = extOf(name)
  const raw = String(content ?? '')
  const base = name.replace(/\.[a-z0-9]+$/i, '')
  if (!TEXT_TYPES.includes(ext)) throw new Error(`tipo de arquivo não suportado como texto (${ext || 'sem extensão'}). Use ${UPLOAD_TYPES.join(', ')}${BINARY_TYPES.includes(ext) ? ', enviado em base64' : ''}.`)
  if (ext === '.csv') {
    const [head, ...rows] = parseCsv(raw)
    if (!head) return { title: base, text: '' }
    return { title: base, text: rows.map(r => head.map((h, i) => (r[i] ?? '').trim() ? `${h.trim()}: ${r[i].trim()}` : '').filter(Boolean).join('\n')).join('\n\n') }
  }
  if (ext === '.json') {
    let data
    try { data = JSON.parse(raw) } catch { throw new Error('JSON inválido') }
    const items = Array.isArray(data) ? data : [data]
    const flat = (o, p = '') => Object.entries(o ?? {}).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? flat(v, `${p}${k}.`) : [`${p}${k}: ${Array.isArray(v) ? v.join(', ') : v}`]))
    return { title: base, text: items.map(it => (it && typeof it === 'object' ? flat(it).join('\n') : String(it))).join('\n\n') }
  }
  if (ext === '.html' || ext === '.htm') {
    const h = htmlToText(raw)
    return { title: h.title || base, text: h.text }
  }
  return { title: /^#\s+(.+)$/m.exec(raw)?.[1]?.trim() || base, text: raw.replace(/^﻿/, '') }
}

/**
 * Fetch a page and, if `maxPages > 1`, same-site pages linked from it
 * (breadth-first, same origin, same path prefix). `fetchFn` is the
 * egress-checked fetch, which refuses redirects: a 3xx to the same origin is
 * followed here, re-checked by the same fetch.
 * @returns {Promise<{ pages: { url: string, title: string, text: string }[], skipped: { url: string, reason: string }[] }>}
 */
export async function fetchPages(startUrl, { maxPages = 1, fetchFn, maxBytes = 2_000_000, signal } = {}) {
  const start = new URL(startUrl)
  const prefix = start.pathname.replace(/[^/]*$/, '')
  const queue = [start.href]
  const seen = new Set()
  const pages = []
  const skipped = []
  const limit = Math.min(Math.max(1, maxPages | 0), 25)
  while (queue.length && pages.length < limit) {
    if (signal?.aborted) break
    const href = queue.shift().replace(/#.*$/, '')
    if (seen.has(href)) continue
    seen.add(href)
    try {
      let url = href
      let res
      for (let hop = 0; hop < 4; hop++) {
        res = await fetchFn(url, { headers: { accept: 'text/html,text/plain,text/markdown;q=0.9,*/*;q=0.1', 'user-agent': `${PRODUCT.service}-bot/1.0 (+knowledge import)` } })
        if (res.status < 300 || res.status >= 400) break
        const loc = res.headers.get('location')
        if (!loc) break
        const next = new URL(loc, url)
        if (next.origin !== start.origin) throw new Error(`redireciona para outro site (${next.host})`)
        url = next.href
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const type = res.headers.get('content-type') ?? ''
      if (!/text\/|html|markdown|json|xml/.test(type)) throw new Error(`conteúdo ${type || 'desconhecido'} não é texto`)
      const body = (await readCapped(res, maxBytes)).toString('utf8')
      if (/html|xml/.test(type)) {
        const h = htmlToText(body, url)
        if (h.text.length > 80) pages.push({ url, title: h.title || new URL(url).pathname, text: h.text })
        else skipped.push({ url, reason: 'página sem texto (talvez montada por JavaScript)' })
        for (const l of h.links) {
          const u = new URL(l)
          if (u.origin === start.origin && u.pathname.startsWith(prefix) && !/\.(png|jpe?g|gif|webp|svg|pdf|zip|mp4|mp3|css|js|ico)$/i.test(u.pathname)) queue.push(u.href.replace(/#.*$/, ''))
        }
      } else pages.push({ url, title: new URL(url).pathname, text: body })
    } catch (e) {
      skipped.push({ url: href, reason: String(e?.message ?? e).replace(/^egress bloqueado: /, '').slice(0, 200) })
    }
  }
  return { pages, skipped }
}

/** Reciprocal rank fusion: score(d) = Σ 1 / (k + rank), rank from 1. */
export function rrfFuse(rankings, k = 60) {
  const scores = new Map()
  for (const list of rankings) {
    list.forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1)))
  }
  return scores
}
