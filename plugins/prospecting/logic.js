/**
 * Companies that may need the product: found in public maps, read on their own
 * site. Only the generic mailbox a company publishes for contact is ever kept:
 * no person's address, no free mail, no guessed address.
 * @module
 */
import { htmlTokens, PRODUCT } from '../../packages/core/src/sdk.js'

/** OpenStreetMap tags per niche the client can pick. */
export const NICHES = Object.freeze({
  clinica: ['amenity', 'clinic'], odontologia: ['amenity', 'dentist'], imobiliaria: ['office', 'estate_agent'], hotel: ['tourism', 'hotel'],
  escola: ['amenity', 'school'], academia: ['leisure', 'fitness_centre'], advocacia: ['office', 'lawyer'], contabilidade: ['office', 'accountant'],
  veterinaria: ['amenity', 'veterinary'], autoescola: ['amenity', 'driving_school'], faculdade: ['amenity', 'university'], concessionaria: ['shop', 'car'], hospital: ['amenity', 'hospital'],
})

const fold = v => String(v ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
const clean = (v, n) => String(v ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n)

const bare = v => fold(v).replace(/[^a-z0-9]+/g, ' ').trim()
/** Is this passage really in the text? Case, accents and punctuation aside; a word or two proves nothing. */
export const quotes = (text, passage) => bare(passage).length >= 12 && ` ${bare(text)} `.includes(` ${bare(passage)} `)

/** Every niche in every city, in a fixed order the cursor can walk. */
export function targetsOf(settings) {
  const list = v => String(v ?? '').split(/[\n,;]+/).map(x => x.trim()).filter(Boolean)
  const niches = list(settings.niches).map(fold).filter(n => Object.hasOwn(NICHES, n))
  return list(settings.cities).slice(0, 30).flatMap(city => niches.map(niche => ({ city, niche })))
}

const NOT_A_SITE = /(?:^|\.)(?:instagram|facebook|fb|linktr|wa|whatsapp|api\.whatsapp|youtube|linkedin|twitter|x|tiktok|google|goo|bit|booking|tripadvisor|ifood|doctoralia|linkedin)\.(?:com|ee|me|gl|ly|com\.br)$/i

/** `https://www.sol.com.br/unidade` → `sol.com.br`; undefined for a social page or an address that is not public. */
export function siteHost(v) {
  let u
  try { u = new URL(/^https?:\/\//i.test(v ?? '') ? v : `https://${v}`) } catch { return undefined }
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  return /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(host) && !u.port && !NOT_A_SITE.test(host) ? host : undefined
}

const UA = { 'user-agent': PRODUCT.service }

/** @returns {Promise<number[] | undefined>} south, west, north, east */
export async function cityBox(fetchFn, city) {
  const q = new URLSearchParams({ q: `${city}, Brasil`, countrycodes: 'br', format: 'jsonv2', limit: '1' })
  const res = await fetchFn(`https://nominatim.openstreetmap.org/search?${q}`, { headers: UA })
  if (!res.ok) throw new Error(`mapa HTTP ${res.status}`)
  const b = (await res.json())?.[0]?.boundingbox?.map(Number)
  return b?.length === 4 && b.every(Number.isFinite) ? [b[0], b[2], b[1], b[3]] : undefined
}

/** Places of one niche that publish a site. */
export async function findPlaces(fetchFn, box, { niche, city }) {
  const [k, v] = NICHES[niche]
  const data = `[out:json][timeout:50][bbox:${box.join(',')}];(nwr["${k}"="${v}"]["website"];nwr["${k}"="${v}"]["contact:website"];);out tags 300;`
  const res = await fetchFn('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { ...UA, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ data }).toString() })
  if (!res.ok) throw new Error(`mapa HTTP ${res.status}`)
  const d = await res.json()
  // Overpass answers 200 with a remark when it ran out of time.
  if (d?.remark && !d.elements?.length) throw new Error('o mapa não terminou a busca')
  return placesOf(d?.elements, { niche, city })
}

/** One row per site: a chain with ten branches is one company. */
export function placesOf(elements, { niche, city }) {
  const out = new Map()
  for (const { tags = {} } of elements ?? []) {
    const host = siteHost(tags.website ?? tags['contact:website'])
    if (host && tags.name && !out.has(host)) out.set(host, { key: host, status: 'found', data: { site: host, name: clean(tags.name, 120), niche, city: clean(city, 80) } })
  }
  return [...out.values()]
}

/** Mailboxes a company publishes so that anybody writes to it. */
const ROLE = /^(?:contato|contatos|comercial|atendimento|vendas|info|informacoes|ola|oi|hello|contact|sales|secretaria|recepcao|adm|administrativo|administracao|marketing|geral|faleconosco|negocios|parcerias)$/
export function pickMailbox(emails, host) {
  return [...new Set(emails.map(e => e.toLowerCase()))].find(e => {
    const [user, domain] = e.split('@')
    return ROLE.test(user.replace(/[._-]/g, '')) && (domain === host || host.endsWith(`.${domain}`) && domain.split('.').length > 2)
  })
}

/** What robots.txt says to everybody. */
export function robotsAllow(text, path = '/') {
  let mine = false
  let heading = false
  const rules = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*(user-agent|disallow|allow)\s*:\s*([^#]*)/i.exec(line)
    if (!m) continue
    const [k, v] = [m[1].toLowerCase(), m[2].trim()]
    if (k === 'user-agent') { mine = (heading && mine) || v === '*'; heading = true; continue }
    heading = false
    if (mine && v && path.startsWith(v.replace(/\*.*$/, ''))) rules.push([v.length, k === 'allow'])
  }
  return rules.sort((a, b) => b[0] - a[0] || b[1] - a[1])[0]?.[1] ?? true
}

const ENTITY = { amp: '&', nbsp: ' ', lt: ' ', gt: ' ', quot: '"', '#64': '@', '#39': "'" }
const ACCENT = { acute: '́', grave: '̀', circ: '̂', tilde: '̃', cedil: '̧' }
const decode = v => v.replace(/&(amp|nbsp|lt|gt|quot|#64|#39);/g, (_, k) => ENTITY[k])
  .replace(/&([a-z])(acute|grave|circ|tilde|cedil);/gi, (_, c, k) => (c + ACCENT[k.toLowerCase()]).normalize('NFC'))
export const htmlText = html => {
  const out = []
  for (const t of htmlTokens(html, { skip: ['script', 'style', 'noscript', 'svg', 'template'] })) out.push(t.text ?? ' ')
  return decode(out.join('')).replace(/\s+/g, ' ').trim()
}
export const emailsIn = html => decode(String(html).replace(/%40/g, '@')).match(/[a-z0-9][a-z0-9._-]{0,63}@(?:[a-z0-9-]+\.)+[a-z]{2,}/gi) ?? []

const MAX_PAGE = 400_000
/** A page of this host and no other: redirects are followed by hand, at most three, each one checked again by the egress guard. */
async function page(fetchFn, url, host) {
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetchFn(url, { headers: { ...UA, accept: 'text/html,text/plain' }, signal: AbortSignal.timeout(10_000) })
    const to = res.status >= 300 && res.status < 400 && res.headers.get('location')
    if (to) {
      await res.body?.cancel?.()
      url = new URL(to, url).href
      if (siteHost(url) !== host) throw new Error('o site leva a outro endereço')
      continue
    }
    if (!res.ok) { await res.body?.cancel?.(); throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status }) }
    if (!/text\/(?:html|plain)|xhtml/i.test(res.headers.get('content-type') ?? '')) { await res.body?.cancel?.(); throw new Error('não é uma página') }
    const chunks = []
    let size = 0
    for await (const c of res.body) { chunks.push(c); size += c.length; if (size > MAX_PAGE) break }
    const raw = Buffer.concat(chunks)
    const latin = /charset\s*=\s*["']?(?:iso-8859-1|windows-1252)/i.test(`${res.headers.get('content-type')} ${raw.subarray(0, 2000).toString('latin1')}`)
    return { url, html: raw.toString(latin ? 'latin1' : 'utf8') }
  }
  throw new Error('redirecionamentos demais')
}

const REFUSES = /n[ãa]o\s+(?:aceitamos|desejamos|queremos)\s+(?:receber\s+)?(?:e-?mails?\s+)?(?:spam|prospec[çc][ãa]o|propostas comerciais|contatos? comercia(?:l|is)|e-?mails? comercia(?:l|is))/i

/**
 * Home page and contact page.
 * @returns {Promise<{ email?: string, text?: string, skip?: string }>} `skip` says why this company is left alone
 */
export async function readSite(fetchFn, host) {
  let robots = ''
  try { robots = (await page(fetchFn, `https://${host}/robots.txt`, host)).html } catch (e) { if (e.status === 401 || e.status === 403) return { skip: 'o site não permite leitura automática' } }
  if (!robotsAllow(robots)) return { skip: 'o site não permite leitura automática' }
  const home = await page(fetchFn, `https://${host}/`, host)
  const pages = [home.html]
  const hrefs = []
  for (const t of htmlTokens(home.html, { skip: ['script', 'style'] })) {
    const m = t.tag === 'a' && !t.close && /\shref\s*=\s*["']([^"'#]+)/i.exec(t.raw)
    if (m) try { hrefs.push(new URL(decode(m[1]), home.url)) } catch { /* not a URL */ }
  }
  const link = hrefs
    .find(u => u && /^https?:$/.test(u.protocol) && siteHost(u.href) === host && /contato|contact|fale-?conosco/i.test(u.pathname) && robotsAllow(robots, u.pathname))
  if (link) { try { pages.push((await page(fetchFn, link.href, host)).html) } catch { /* the home page may be enough */ } }
  const text = pages.map(htmlText).join(' ')
  if (REFUSES.test(text)) return { skip: 'o site pede para não receber propostas' }
  const email = pickMailbox(pages.flatMap(emailsIn), host)
  if (!email) return { skip: 'sem e-mail geral da empresa publicado no site' }
  if (text.length < 200) return { skip: 'o site não tem texto para avaliar' }
  return { email, text: clean(htmlText(home.html), 2500) }
}

/** Weekday, 9h to 18h in the product's time zone: the pace of a person, not of a machine. */
export function officeHours(now = Date.now(), timeZone = PRODUCT.timezone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(x => [x.type, x.value]))
  return !['Sat', 'Sun'].includes(p.weekday) && Number(p.hour) >= 9 && Number(p.hour) < 18
}
