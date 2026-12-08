/**
 * Brand import: read a client's public site and turn it into a
 * theme, a starting persona and a first knowledge document.
 *
 * Deterministic and model-free, so it works offline and costs nothing:
 * the same idea as MarketingOps' brand extraction (name, voice, palette,
 * type, logo from the live site), cut down to what a chat theme needs.
 *
 * Every request goes through `guardedFetch` (public addresses only unless
 * the global policy allows private ones, no automatic redirects); redirects
 * are followed by hand so each hop is checked again.
 *
 * @module
 */

import { elements, firstElement, htmlTokens } from './html.js'
import { guardedFetch } from './plugins.js'
import { PRODUCT } from './product.js'

const MAX_HTML = 1_500_000
const MAX_CSS = 400_000
const MAX_STYLESHEETS = 4
const MAX_REDIRECTS = 4
const UA = `Mozilla/5.0 (compatible; ${PRODUCT.service}-BrandImport/1.0)`

// ── fetching ────────────────────────────────────────────────────────────────

async function readCapped(res, cap) {
  const reader = res.body?.getReader()
  if (!reader) return ''
  const chunks = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    chunks.push(value)
    if (size >= cap) { await reader.cancel().catch(() => {}); break }
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks.map(c => Buffer.from(c))).subarray(0, cap))
}

/** GET with manual, re-checked redirects. Returns { url, text, type }. */
async function get(url, { policy, cap, deps, accept }) {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await guardedFetch(current, { headers: { 'user-agent': UA, accept } }, { permissions: ['network:*'], policy }, deps)
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location'), current).href
      continue
    }
    if (!res.ok) throw new Error(`${new URL(current).host} respondeu ${res.status}`)
    return { url: current, text: await readCapped(res, cap), type: res.headers.get('content-type') ?? '' }
  }
  throw new Error('redirecionamentos demais')
}

// ── HTML parsing (regex: we only need a handful of tags) ────────────────────

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
/** One pass: `&amp;lt;` is the text `&lt;`, never `<`. */
const decode = s => String(s ?? '').replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi, (whole, dec, hex, name) => {
  if (name) return NAMED[name.toLowerCase()]
  const code = dec !== undefined ? Number(dec) : parseInt(hex, 16)
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole
})

/** Attributes of every `<tag ...>` in the document. */
function tags(html, name) {
  const out = []
  for (const t of htmlTokens(html)) {
    if (!t.tag || t.close || (name !== '*' && t.tag !== name)) continue
    const attrs = {}
    for (const a of t.raw.slice(t.tag.length + 1, -1).matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
      attrs[a[1].toLowerCase()] = decode(a[3] ?? a[4] ?? a[5] ?? '')
    }
    out.push(attrs)
  }
  return out
}

function meta(html, ...keys) {
  const all = tags(html, 'meta')
  for (const k of keys) {
    const hit = all.find(m => (m.property ?? m.name ?? '').toLowerCase() === k && m.content?.trim())
    if (hit) return hit.content.trim()
  }
  return ''
}

const abs = (href, base) => { try { const u = new URL(href, base); return ['http:', 'https:'].includes(u.protocol) ? u.href : '' } catch { return '' } }

/** Visible text, roughly: scripts, styles and tags out, whitespace collapsed. */
export function visibleText(html, skip = []) {
  const out = []
  for (const t of htmlTokens(html, { skip: ['script', 'style', 'noscript', 'svg', 'template', 'iframe', ...skip] })) {
    out.push(t.text ?? (t.tag === 'br' || (t.close && LINE.has(t.tag)) ? '\n' : ' '))
  }
  return decode(out.join('')).split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
}
const LINE = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'tr', 'header', 'footer'])

// ── colour ──────────────────────────────────────────────────────────────────

function toRgb(css) {
  const s = String(css).trim().toLowerCase()
  let m = /^#([0-9a-f]{3,8})$/.exec(s)
  if (m) {
    let h = m[1]
    if (h.length === 3 || h.length === 4) h = [...h.slice(0, 3)].map(c => c + c).join('')
    if (h.length !== 6 && h.length !== 8) return null
    if (h.length === 8 && parseInt(h.slice(6), 16) < 128) return null
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16))
  }
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s)
  if (m) {
    if (m[4] !== undefined && parseFloat(m[4]) < (m[4].endsWith('%') ? 50 : 0.5)) return null
    return [m[1], m[2], m[3]].map(Number).map(v => Math.min(255, v))
  }
  return null
}
const hex = rgb => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('')
function hsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { h: h * 60, s, l }
}
/** WCAG relative luminance. */
export function luminance(rgb) {
  const [r, g, b] = rgb.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const saturated = rgb => { const { s, l } = hsl(rgb); return s >= 0.35 && l >= 0.18 && l <= 0.82 }
const hueGap = (a, b) => { const d = Math.abs(hsl(a).h - hsl(b).h) % 360; return Math.min(d, 360 - d) }

const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g
const BRAND_VAR = /^--[\w-]*(?:primary|brand|accent|main|theme|highlight|cta)/i

/** Every rule of a stylesheet, in one pass: somebody else's CSS never meets a backtracking expression. */
function cssRules(css) {
  return String(css).split('}').flatMap(block => {
    const at = block.lastIndexOf('{')
    if (at < 0) return []
    const decls = block.slice(at + 1, at + 20_000).split(';').map(d => { const i = d.indexOf(':'); return i < 0 ? null : [d.slice(0, i).slice(-120).trim().toLowerCase(), d.slice(i + 1, i + 400).trim()] }).filter(Boolean)
    return [{ selector: block.slice(Math.max(0, block.lastIndexOf('{', at - 1) + 1, at - 2000), at).trim().toLowerCase(), decls }]
  })
}
const ofPage = rule => /(?:^|[,\s])(?:body|html|:root)$/.test(rule.selector)

/**
 * Score colours in CSS: brand-named custom properties count most, then
 * backgrounds of buttons/links/CTAs, then any non-neutral use.
 */
export function paletteFrom(css, themeColor) {
  const score = new Map()
  const bump = (c, w) => { const rgb = toRgb(c); if (!rgb || !saturated(rgb)) return; const k = hex(rgb); score.set(k, (score.get(k) ?? 0) + w) }
  for (const { selector, decls } of cssRules(css)) {
    const strong = /\b(btn|button|cta|primary|brand)\b|button|\ba\b|a:hover|\.link/.test(selector)
    for (const [p, value] of decls) {
      if (BRAND_VAR.test(p)) for (const c of value.match(COLOR_RE) ?? []) bump(c, 25)
      if (!/^(background(-color)?|color|border(-color)?|fill|outline-color)$/.test(p)) continue
      for (const c of value.match(COLOR_RE) ?? []) bump(c, strong && p.startsWith('background') ? 6 : strong ? 3 : 1)
    }
  }
  const themeRgb = themeColor ? toRgb(themeColor) : null
  if (themeRgb && saturated(themeRgb)) score.set(hex(themeRgb), (score.get(hex(themeRgb)) ?? 0) + 40)
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k)
  const accent = ranked[0]
  const second = accent ? ranked.slice(1).find(k => hueGap(toRgb(k), toRgb(accent)) >= 30) : undefined
  return { accent, accent_2: second, ranked: ranked.slice(0, 8) }
}

/** Background and text colour of `body`/`html`/`:root`, if declared. */
function baseColors(css) {
  const out = {}
  for (const rule of cssRules(css).filter(ofPage)) {
    const bg = rule.decls.find(([p]) => /^background(?:-color)?$/.test(p))?.[1].match(COLOR_RE)?.[0]
    const fg = rule.decls.find(([p]) => p === 'color')?.[1].match(COLOR_RE)?.[0]
    if (bg && toRgb(bg) && !out.background) out.background = hex(toRgb(bg))
    if (fg && toRgb(fg) && !out.text) out.text = hex(toRgb(fg))
  }
  return out
}

// ── type ────────────────────────────────────────────────────────────────────

const GENERIC = /^(inherit|initial|unset|sans-serif|serif|monospace|system-ui|-apple-system|blinkmacsystemfont|ui-sans-serif|ui-serif|ui-rounded|ui-monospace|cursive|emoji|segoe ui|roboto|helvetica( neue)?|arial|.*emoji.*|.*symbol.*|.*icon.*|fontawesome.*|var\(.*)$/i
function fontsFrom(html, css, base) {
  const googleUrl = tags(html, 'link').map(l => abs(l.href, base)).find(u => /^https:\/\/fonts\.googleapis\.com\/css/.test(u))
  const imported = /@import\s+(?:url\()?['"]?(https:\/\/fonts\.googleapis\.com\/css[^'")\s]+)/i.exec(css)?.[1]
  const fontUrl = googleUrl || imported || ''
  let family = ''
  if (fontUrl) family = decodeURIComponent(/family=([^:&;]+)/.exec(fontUrl)?.[1] ?? '').replace(/\+/g, ' ')
  if (!family) {
    const rules = cssRules(css)
    const font = list => list.flatMap(r => r.decls).find(([p]) => p === 'font-family')?.[1]
    const decl = font(rules.filter(ofPage)) ?? font(rules) ?? ''
    family = decl.split(',').map(f => f.trim().replace(/^['"]|['"]$/g, '')).find(f => f && !GENERIC.test(f)) ?? ''
  }
  const lower = family.toLowerCase()
  const style = /serif|garamond|playfair|merriweather|lora|georgia|times|baskerville/.test(lower) && !/sans/.test(lower) ? 'serif'
    : /nunito|quicksand|rounded|comfortaa|varela|fredoka|baloo/.test(lower) ? 'rounded' : 'system'
  return { family, fontUrl: /^https:\/\/fonts\.googleapis\.com\/css2?\?/.test(fontUrl) ? fontUrl : '', style }
}

// ── logo ────────────────────────────────────────────────────────────────────

function logoFrom(html, base) {
  const links = tags(html, 'link')
  const size = l => Math.max(0, ...String(l.sizes ?? '').split(/\s+/).map(s => Number(s.split('x')[0]) || 0))
  const touch = links.filter(l => /apple-touch-icon/i.test(l.rel ?? '') && l.href).sort((a, b) => size(b) - size(a))[0]
  const icons = links.filter(l => /(^|\s)icon(\s|$)/i.test(l.rel ?? '') && l.href).sort((a, b) => size(b) - size(a))
  const bigIcon = icons.find(l => size(l) >= 96 || /\.svg(\?|$)/i.test(l.href))
  const logoImg = tags(html, 'img').find(i => /logo/i.test(`${i.class ?? ''} ${i.id ?? ''} ${i.alt ?? ''} ${i.src ?? ''}`) && i.src && !i.src.startsWith('data:'))
  const ogImage = meta(html, 'og:image', 'twitter:image')
  // The chat shows a small square: an app icon reads better than a wide wordmark.
  const square = touch ?? bigIcon ?? icons[0]
  return {
    logo_url: abs(square?.href ?? logoImg?.src ?? '', base) || abs(ogImage, base),
    wordmark_url: abs(logoImg?.src ?? '', base),
    image_url: abs(ogImage, base),
  }
}

// ── name and copy ───────────────────────────────────────────────────────────

function nameFrom(html, host) {
  const label = host.replace(/^www\./, '').split('.')[0].toLowerCase()
  const norm = t => t.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const title = decode(firstElement(html, 'title') ?? '').trim()
  for (const raw of [meta(html, 'og:site_name', 'application-name', 'apple-mobile-web-app-title'), title]) {
    const parts = raw.split(/\s+[|–—·•:-]\s+/).map(s => s.trim()).filter(Boolean)
    if (!parts.length) continue
    // The part that spells the domain is the name ("Somos incansáveis | Nubank" → Nubank).
    const byHost = parts.find(p => norm(p).includes(label) || label.includes(norm(p)))
    if (byHost) return byHost
    // "Início | Marca": drop page words; titles conventionally end with the brand.
    const named = parts.filter(p => !/^(home|homepage|início|inicio|página inicial|pagina inicial|bem-vindo|welcome|site oficial|official site)$/i.test(p) && p.length <= 40)
    if (named.length === 1 || (named.length && parts.length === 2)) return named[named.length - 1]
  }
  return label.replace(/^./, c => c.toUpperCase())
}

const clip = (s, n) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…')

/** Main navigation labels, to suggest conversation starters. */
function navLabels(html) {
  const nav = firstElement(html, 'nav') ?? firstElement(html, 'header') ?? ''
  const skip = /^(home|início|inicio|página inicial|blog|menu|buscar|search|carrinho|cart|minha conta|account|en|pt|es)$|login|entrar|sign ?in|log ?in|cadastr|sign ?up|baixe|download/i
  const seen = new Set()
  return elements(nav, 'a', 100).map(x => visibleText(x).replace(/\s+/g, ' ').trim())
    .filter(t => t.length >= 3 && t.length <= 28 && !skip.test(t) && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()))
    .slice(0, 4)
}

// ── the extraction ──────────────────────────────────────────────────────────

/**
 * Read a site and propose a brand.
 * @param {string} url
 * @param {{ policy: { allowPrivateUrls: boolean, egressAllowlist?: string[] }, deps?: object }} opts
 */
export async function extractBrand(url, { policy, deps } = {}) {
  let start
  try { start = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`) } catch { throw new Error('URL inválida') }
  if (!['http:', 'https:'].includes(start.protocol)) throw new Error('use um endereço http(s)')
  const p = { egressAllowlist: [], allowPrivateUrls: !!policy?.allowPrivateUrls }

  const page = await get(start.href, { policy: p, cap: MAX_HTML, deps, accept: 'text/html,application/xhtml+xml' })
  if (page.type && !/html|xml/i.test(page.type)) throw new Error(`a página não é HTML (${page.type})`)
  const html = page.text
  const base = abs(tags(html, 'base')[0]?.href ?? '', page.url) || page.url
  const host = new URL(page.url).host

  // Inline styles + a few same-site stylesheets (third-party CSS is mostly widgets).
  let css = elements(html, 'style').join('\n')
  css += '\n' + tags(html, '*').map(a => a.style).filter(Boolean).map(s => `x{${s}}`).join('\n')
  const sheets = tags(html, 'link').filter(l => /stylesheet/i.test(l.rel ?? '') && l.href).map(l => abs(l.href, base)).filter(Boolean)
  // The site's own CSS first (it may live on a CDN host), widget/font CSS never.
  const apex = host.replace(/^www\./, '').split('.').slice(-2).join('.')
  const thirdParty = /fonts\.googleapis|cookie|consent|onetrust|intercom|zendesk|hotjar|gstatic|recaptcha|youtube|vimeo|facebook|tiktok|twitter|cdnjs|jsdelivr|unpkg|bootstrapcdn|fontawesome/i
  const ownFirst = sheets.filter(h => !thirdParty.test(h)).sort((a, b) => Number(new URL(b).host.endsWith(apex)) - Number(new URL(a).host.endsWith(apex)))
  const notes = []
  for (const href of ownFirst.slice(0, MAX_STYLESHEETS)) {
    try { css += '\n' + (await get(href, { policy: p, cap: MAX_CSS, deps, accept: 'text/css' })).text } catch (e) { notes.push(`CSS não lido (${new URL(href).pathname}): ${e.message}`) }
  }

  const themeColor = meta(html, 'theme-color', 'msapplication-tilecolor')
  const palette = paletteFrom(css, themeColor)
  const basec = baseColors(css)
  const fonts = fontsFrom(html, css, base)
  const logo = logoFrom(html, base)
  const name = nameFrom(html, host)
  const description = meta(html, 'description', 'og:description', 'twitter:description')
  const lang = (tags(html, 'html')[0]?.lang ?? '').trim() || 'pt-BR'
  const bgRgb = basec.background ? toRgb(basec.background) : null
  const mode = bgRgb && luminance(bgRgb) < 0.2 ? 'dark' : 'light'
  const text = visibleText(html, ['nav', 'footer'])
  const en = /^en/i.test(lang)

  if (!palette.accent) notes.push('nenhuma cor de marca clara no CSS; usei o padrão')
  if (!logo.logo_url) notes.push('nenhum logo/ícone encontrado')
  if (!fonts.family) notes.push('fonte não identificada')

  const theme = {
    title: name,
    tagline: clip(description || '', 90),
    mode,
    accent: palette.accent ?? '#2f5bea',
    ...(palette.accent_2 ? { accent_2: palette.accent_2 } : {}),
    ...(mode === 'light' && basec.background && luminance(toRgb(basec.background)) > 0.6 ? { background: basec.background } : {}),
    ...(mode === 'light' && basec.text && luminance(toRgb(basec.text)) < 0.2 ? { text: basec.text } : {}),
    font: fonts.style,
    ...(fonts.family ? { font_family: fonts.family } : {}),
    ...(fonts.fontUrl ? { font_url: fonts.fontUrl } : {}),
    ...(logo.logo_url ? { logo_url: logo.logo_url } : {}),
    welcome: en ? `Hi! I'm ${name}'s virtual assistant. How can I help?` : `Olá! Sou o assistente virtual de ${name}. Como posso ajudar?`,
    starters: navLabels(html),
    source_url: page.url,
  }
  const persona = en
    ? `You are ${name}'s virtual assistant.${description ? ` About the business: ${description}` : ''}\nTone: friendly, clear and brief. Answer only from the knowledge base and tools; when unsure, say the team will confirm.`
    : `Você é o assistente virtual de ${name}.${description ? ` Sobre o negócio: ${description}` : ''}\nTom: cordial, claro e objetivo. Responda só com base na base de conhecimento e nas ferramentas; se não souber, diga que a equipe confirma.`

  return {
    url: page.url, name, description, language: lang, theme, persona,
    knowledge: text.length > 200 ? { title: `Site: ${host}`, text: `Conteúdo da página ${page.url}\n\n${clip(text, 20_000)}` } : null,
    assets: { ...logo, palette: palette.ranked, font_family: fonts.family },
    notes,
  }
}
