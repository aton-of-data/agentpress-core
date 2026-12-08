// Studio language. Portuguese in the code is the key: nothing here rewrites a template.
// The catalog (GET /press/v1/i18n/<locale>) is loaded before the first render and the
// page is translated where it is: text nodes, title/placeholder/aria-label, once for the
// document and once for every later change. Data written by people or models carries
// translate="no" in the templates and is left alone. If the catalog does not load,
// Studio works in Portuguese.
import { translateText } from './i18n-text.js'

export const LOCALES = { 'pt-BR': 'Português', en: 'English', es: 'Español' }
export const SOURCE = 'pt-BR'
const KEY = 'press.locale'
const ATTRS = ['title', 'placeholder', 'aria-label']
/** Subtrees never translated: code, scripts, and anything marked as data. */
const PRUNE = 'script,style,code,pre,textarea,[translate="no"]'
const EDITABLE = '[contenteditable]:not([contenteditable="false"])'

/** The supported locale nearest to a tag (`en-GB` → `en`), or undefined. */
export function match(tag) {
  const want = String(tag ?? '').trim().toLowerCase()
  const all = Object.keys(LOCALES)
  return all.find(l => l.toLowerCase() === want) ?? (/^[a-z]{2,3}(?:-|$)/.test(want) ? all.find(l => l.split('-')[0] === want.split('-')[0]) : undefined)
}

/** The language to use: the person's choice, else the browser's, else the product's. */
export async function pick({ storage, languages, fetchMeta }) {
  const chosen = match(storage?.getItem(KEY))
  if (chosen) return chosen
  for (const l of languages ?? []) { const m = match(l); if (m) return m }
  return match((await fetchMeta?.())?.language) ?? SOURCE
}

/**
 * Translate a document and keep it translated.
 * @param {Document} doc
 * @param {(text: string) => string} t
 * @returns {{ translate(root: Node): void, stop(): void }}
 */
export function translateDom(doc, t) {
  const SHOW = { element: 1, text: 4 }
  const view = doc.defaultView
  const wrote = new WeakMap()
  const inData = el => !!el && (!!el.closest?.(PRUNE) || !!el.closest?.(EDITABLE))

  function text(node) {
    if (wrote.get(node) === node.data || !node.parentElement || inData(node.parentElement)) return
    const out = t(node.data)
    if (out !== node.data) { node.data = out; wrote.set(node, out) }
  }
  function attrs(el) {
    if (el.closest?.('script,style,[translate="no"]')) return
    for (const a of ATTRS) {
      const v = el.getAttribute(a)
      if (v == null) continue
      let mine = wrote.get(el)
      if (mine?.[a] === v) continue
      const out = t(v)
      if (out === v) continue
      el.setAttribute(a, out)
      if (!mine) wrote.set(el, (mine = {}))
      mine[a] = out
    }
  }
  function translate(root) {
    if (root.nodeType === 3) return text(root)
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return
    const start = root.nodeType === 1 ? root : null
    if (start && (start.closest?.('script,style,[translate="no"]') || inData(start.parentElement) && !start.matches?.('textarea'))) return
    if (start) attrs(start)
    const walker = doc.createTreeWalker(root, SHOW.element | SHOW.text, {
      acceptNode(n) {
        if (n.nodeType === 3) return 1
        if (n.matches(PRUNE) || n.matches(EDITABLE)) { if (n.matches('textarea')) attrs(n); return 2 }
        attrs(n)
        return 3
      },
    })
    for (let n = walker.nextNode(); n; n = walker.nextNode()) text(n)
  }

  const observer = new view.MutationObserver(records => {
    for (const r of records) {
      if (r.type === 'childList') r.addedNodes.forEach(translate)
      else if (r.type === 'characterData') text(r.target)
      else if (r.type === 'attributes') attrs(r.target)
    }
    // What the loop above wrote came back as records of its own: they are not news.
    observer.takeRecords()
  })
  observer.observe(doc.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS })
  translate(doc.documentElement)
  return { translate, stop: () => observer.disconnect() }
}

export let locale = SOURCE
let catalog = {}
/** Translate one text (a built message, a confirm). */
export const t = text => translateText(String(text ?? ''), catalog)
/** A stored text (a card report) translated only if it is a whole catalog text: anything else a person or model wrote stays. */
export const known = text => (typeof text === 'string' && Object.hasOwn(catalog, text) && catalog[text] ? catalog[text] : text)

/** The language picker, in native names. Choosing reloads the page, so every view is built again in it. */
export const localeSelect = () => `<select data-locale aria-label="Idioma" class="locale">${Object.entries(LOCALES).map(([k, name]) => `<option value="${k}" translate="no"${k === locale ? ' selected' : ''}>${name}</option>`).join('')}</select>`

async function start() {
  const log = (...a) => console.warn('[i18n]', ...a)
  const asked = await pick({
    storage: localStorage, languages: navigator.languages?.length ? navigator.languages : [navigator.language],
    fetchMeta: () => fetch('/press/v1/meta').then(r => (r.ok ? r.json() : null)).catch(() => null),
  })
  try {
    const res = await fetch(`/press/v1/i18n/${asked}`, { signal: AbortSignal.timeout(5000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    catalog = await res.json()
    locale = asked
  } catch (e) { log(`no catalog for ${asked}: Studio stays in Portuguese`, e?.message ?? e) }
  document.documentElement.lang = locale

  // Every call to the API says which language its person reads, so errors come back in it.
  const plain = window.fetch.bind(window)
  window.fetch = (input, init) => {
    if (typeof input !== 'string' || !input.startsWith('/press/')) return plain(input, init)
    const headers = new Headers(init?.headers)
    headers.set('x-press-locale', locale)
    return plain(input, { ...init, headers })
  }
  for (const k of ['confirm', 'alert', 'prompt']) {
    const native = window[k].bind(window)
    window[k] = (message, ...rest) => native(t(message), ...rest)
  }
  document.addEventListener('change', e => {
    const s = e.target?.closest?.('select[data-locale]')
    if (!s) return
    localStorage.setItem(KEY, s.value)
    location.reload()
  })
  if (Object.keys(catalog).length) translateDom(document, t)
}

if (typeof document !== 'undefined' && typeof window !== 'undefined' && document.documentElement) await start()
