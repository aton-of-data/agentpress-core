/**
 * Reading other people's HTML in one pass. Regular expressions that look for a
 * closing `>` or `</script>` rescan the rest of the page for every `<`: a hostile
 * page of 600 KB froze the process for minutes. This scanner never looks back.
 * @module
 */

/**
 * @param {string} html
 * @param {{ skip?: string[] }} [opts]  elements dropped with their content
 * @yields {{ text: string } | { tag: string, close: boolean, raw: string }}  `raw` is cut at 4,000 characters
 */
export function* htmlTokens(html, { skip = [] } = {}) {
  const s = String(html ?? '')
  const low = s.toLowerCase()
  // A lower-case form of another length would shift every index.
  const find = (what, from) => (low.length === s.length ? low : s).indexOf(what, from)
  const drop = new Set(skip)
  /** Closing tags this page does not have again: never searched twice. */
  const gone = new Set()
  let i = 0
  while (i < s.length) {
    const lt = s.indexOf('<', i)
    if (lt < 0) { yield { text: s.slice(i) }; return }
    if (lt > i) yield { text: s.slice(i, lt) }
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4)
      if (end < 0) return
      i = end + 3
      continue
    }
    const gt = s.indexOf('>', lt)
    // An unfinished tag: nothing after it is text a reader would see.
    if (gt < 0) return
    const m = /^<(\/?)([a-z][a-z0-9-]{0,30})/i.exec(s.slice(lt, lt + 34))
    i = gt + 1
    if (!m) continue
    const tag = m[2].toLowerCase()
    if (!m[1] && drop.has(tag) && !gone.has(tag)) {
      const end = find(`</${tag}`, gt)
      if (end >= 0) {
        const close = s.indexOf('>', end)
        if (close < 0) return
        yield { text: ' ' }
        i = close + 1
        continue
      }
      // Browsers read an unclosed script to the end; an unclosed <nav> is only a forgotten tag.
      if (tag === 'script' || tag === 'style') return
      gone.add(tag)
    }
    yield { tag, close: !!m[1], raw: s.slice(lt, Math.min(gt + 1, lt + 4000)) }
  }
}

/** The inside of every `<tag>…</tag>`, up to `max`. */
export function elements(html, tag, max = 50) {
  const s = String(html ?? '')
  const low = s.toLowerCase()
  const out = []
  if (low.length !== s.length) return out
  for (let i = 0; out.length < max;) {
    const at = low.indexOf(`<${tag}`, i)
    const open = at < 0 ? -1 : s.indexOf('>', at)
    if (open < 0) break
    if (/[a-z0-9-]/.test(low[at + tag.length + 1] ?? '')) { i = at + 1; continue }
    const end = low.indexOf(`</${tag}`, open)
    if (end < 0) break
    out.push(s.slice(open + 1, end))
    i = end + tag.length
  }
  return out
}

/** The inside of the first `<tag>…</tag>`, or undefined. */
export const firstElement = (html, tag) => elements(html, tag, 1)[0]

/** Read a response up to `max` bytes and stop the transfer there. @returns {Promise<Buffer>} */
export async function readCapped(res, max) {
  const chunks = []
  let size = 0
  for await (const c of res.body ?? []) {
    chunks.push(c)
    size += c.length
    if (size >= max) break
  }
  return Buffer.concat(chunks.map(c => Buffer.from(c))).subarray(0, max)
}
