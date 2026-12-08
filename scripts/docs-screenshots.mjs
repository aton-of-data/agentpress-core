#!/usr/bin/env node
// Screenshots of Studio and the chat for the visual guides (docs/studio-guide*.md), in each Studio
// language. Drives a local Chrome through the DevTools Protocol (no dependency) against a running
// server that you started for this, on its own database. Never point it at a server with real data:
// `--seed` imports example clients and writes conversations, leads and cards with example contacts.
//
//   DATABASE_URL=postgresql://press:press@localhost:5432/press_docs PRESS_PORT=8790 \
//     PRESS_ADMIN_EMAIL=docs@example.com PRESS_ADMIN_PASSWORD=docs-password-1 pnpm dev
// With a provider key in the environment the answers come from a real model, as in the published
// pictures; `pnpm offline` works too, with answers quoted from the knowledge base.
//   DOCS_ADMIN_EMAIL=docs@example.com DOCS_ADMIN_PASSWORD=docs-password-1 \
//     node scripts/docs-screenshots.mjs --url http://127.0.0.1:8790 --seed
//
// Options: --url (default http://127.0.0.1:8790), --out (default docs/images/studio), --langs
// (default en,pt-BR,es), --only <shot,shot>, --seed, --enterprise. CHROME_PATH overrides the browser.
//
// --enterprise adds the shots named `*-ee` (Enterprise state). Start that server with a demo key in
// PRESS_LICENSE_KEY. The demo key comes from the maintainers' private tooling, is passed only through
// the server's environment, and is never written to a file. Its public key must be in the keyring
// (`VENDOR_KEYS`, docs/licence-keys.md) of that server. Before the shots, set the sso_oidc plugin's global settings to example values
// (issuer https://idp.example.com, client_id agentpress-docs, client_secret example-secret) and
// create the custom role `atendimento_senior` ("Atendimento sênior", scope tenant) in Studio or with
// PUT /press/api/global/roles. The script itself makes one audit export and a temporary client
// `<client>-white` (theme.hide_branding) that it deletes at the end.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from './create.mjs'

const args = parseArgs(process.argv.slice(2))
const base = String(args.url ?? 'http://127.0.0.1:8790').replace(/\/$/, '')
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) { console.error('--url must be a local server (http://127.0.0.1:<port>)'); process.exit(2) }
const out = String(args.out ?? 'docs/images/studio')
const langs = String(args.langs ?? 'en,pt-BR,es').split(',')
const only = args.only ? new Set(String(args.only).split(',')) : null
const email = process.env.DOCS_ADMIN_EMAIL, password = process.env.DOCS_ADMIN_PASSWORD
if (!email || !password) { console.error('set DOCS_ADMIN_EMAIL and DOCS_ADMIN_PASSWORD (the administrator e-mail and password that server was started with)'); process.exit(2) }

/** The example client each language's pictures show. */
const CLIENT = { en: 'northwind-saas', 'pt-BR': 'clinica-sorriso', es: 'clinica-sorriso' }

async function api(method, path, body, token) {
  const r = await fetch(`${base}/press/api${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${data.error ?? ''}`)
  return data
}

const login = await fetch(`${base}/press/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
if (!login.ok) { console.error(`sign-in failed: ${login.status}`); process.exit(1) }
const { token } = await login.json()

if (args.seed) await seed()
if (args.enterprise) await prepareEnterprise()

/** Checks the licence, makes a real audit export and imports a temporary client without the branding. */
async function prepareEnterprise() {
  const lic = await api('GET', '/global/license', null, token)
  if (lic.edition !== 'enterprise') { console.error(`--enterprise needs an Enterprise key in PRESS_LICENSE_KEY of the server (edition is ${lic.edition})`); process.exit(1) }
  const exported = await fetch(`${base}/press/api/global/audit/export?format=csv`, { headers: { authorization: `Bearer ${token}` } })
  if (!exported.ok) { console.error(`audit export failed: ${exported.status}`); process.exit(1) }
  await exported.text()
  const have = new Set((await api('GET', '/tenants', null, token)).map(t => t.slug))
  for (const slug of new Set(Object.values(CLIENT))) {
    if (have.has(`${slug}-white`)) continue
    const yaml = readFileSync(`blueprints/examples/${slug}.yaml`, 'utf8').replace(/^slug: .*$/m, `slug: ${slug}-white`).replace(/^  theme:\n/m, '  theme:\n    hide_branding: true\n')
    await api('POST', '/tenants/import', { yaml }, token)
    console.log(`imported ${slug}-white`)
  }
}

async function seed() {
  const have = new Set((await api('GET', '/tenants', null, token)).map?.(t => t.slug) ?? [])
  for (const slug of new Set(Object.values(CLIENT))) {
    if (!have.has(slug)) {
      await api('POST', '/tenants/import', { yaml: readFileSync(`blueprints/examples/${slug}.yaml`, 'utf8') }, token)
      console.log(`imported ${slug}`)
    }
  }
  // Conversations a real customer would have: different questions, some with a follow-up.
  const talk = {
    'northwind-saas': [
      ['How do I reset my password?', 'And if I lost my 2FA device?'],
      ['Can I import my tasks from a spreadsheet?'],
      ['How much is proration if I add 5 seats mid-cycle?', 'Thanks! Is it charged right away?'],
      ['Do you support SAML SSO?'],
    ],
    'clinica-sorriso': [
      ['Quais convênios vocês aceitam?', 'O Amil cobre limpeza?'],
      ['Qual o horário de funcionamento no sábado?'],
      ['Quanto custa um clareamento?', 'Dá para parcelar?'],
      ['Onde fica a unidade do Cambuí?'],
    ],
  }
  for (const [site, threads] of Object.entries(talk)) {
    for (const turns of threads) {
      const visitor = randomBytes(12).toString('hex')
      for (const text of turns) {
        const r = await fetch(`${base}/press/v1/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ site, visitor, text }) })
        await r.text()
        await sleep(3300)   // the public chat allows 20 messages a minute per address
      }
    }
  }
  const people = {
    'northwind-saas': [
      { name: 'Ana Example', email: 'ana@example.com', company: 'Acme Example', interest: 'Team plan, 25 seats' },
      { name: 'Ben Sample', email: 'ben@example.com', company: 'Sample Ltd', interest: 'SSO and audit log' },
      { name: 'Carla Test', email: 'carla@example.com', company: 'Test Co', interest: 'Data export' },
    ],
    'clinica-sorriso': [
      { name: 'Ana Exemplo', email: 'ana@example.com', interest: 'Clareamento' },
      { name: 'Bruno Teste', phone: '+55 11 90000-0001', interest: 'Implante em 12x' },
      { name: 'Carla Amostra', email: 'carla@example.com', interest: 'Ortodontia infantil' },
    ],
  }
  for (const [slug, leads] of Object.entries(people)) await api('POST', `/tenants/${slug}/leads`, { leads, source: 'manual' }, token).catch(e => console.warn(e.message))
  const cards = {
    'northwind-saas': [['Follow up with Ana about the Team plan', 'backlog'], ['Send the SSO guide to Ben', 'waiting'], ['Confirm Carla\'s export', 'done']],
    'clinica-sorriso': [['Retornar para Ana sobre clareamento', 'backlog'], ['Enviar orçamento de implante ao Bruno', 'waiting'], ['Confirmar consulta da Carla', 'done']],
  }
  for (const [slug, list] of Object.entries(cards)) {
    const t = await api('GET', `/tenants/${slug}`, null, token)
    const agent = (t.published?.agents ?? t.draft?.agents ?? [])[0]?.slug
    for (const [title, lane] of list) await api('POST', `/tenants/${slug}/cards`, { title, lane, assigneeSlug: agent, brief: title }, token).catch(e => console.warn(e.message))
  }
  console.log('seeded conversations, leads and cards')
}

// Page functions are fixed source; their data travels as call arguments (Runtime.callFunctionOn), never as code.
/** Clicks the first element matching the selector (an action before the capture). */
const CLICK_SELECTOR = 'function (selector) { const el = document.querySelector(selector); el?.click(); return !!el }'
/** Clicks the first button whose text is one of the labels. */
const CLICK_TEXT = 'function (labels) { const el = [...document.querySelectorAll("button")].find(b => labels.includes(b.textContent.trim())); el?.click(); return !!el }'
/** Stores the Studio language and the session token (null signs out). */
const SIGN_IN = 'function (lang, token) { localStorage.setItem("press.locale", lang); if (token) localStorage.setItem("press.token", token); else localStorage.removeItem("press.token"); return true }'
/** Scrolls the first card whose text has the word to the top of the page (a card further down a long list). */
const SCROLL_TO_CARD = 'function (word) { const el = [...document.querySelectorAll(".card")].filter(c => c.textContent.includes(word)).pop(); el?.scrollIntoView({ block: "start" }); window.scrollBy(0, -16); return !!el }'
const clickFirst = selector => [CLICK_SELECTOR, selector]
const scrollToCard = word => [SCROLL_TO_CARD, word]
const clickText = labels => [CLICK_TEXT, labels]
// Questions the example clients' knowledge answers. Booking needs a connected calendar, which a
// docs instance has not, so its starters are not clicked.
const ANSWERABLE = ['Reset my password', 'Convênios aceitos']

/** [file name, path after the origin (a Studio hash, or a page)]. `{c}` is the language's client. */
const SHOTS = [
  ['login', '/press/studio/', { signedOut: true }],
  ['clients', '/press/studio/#/'],
  ['summary', '/press/studio/#/t/{c}/resumo'],
  ['try', '/press/studio/#/t/{c}/testar', { act: clickText(ANSWERABLE) }],
  ['agents', '/press/studio/#/t/{c}/agentes'],
  ['rules', '/press/studio/#/t/{c}/regras'],
  ['theme', '/press/studio/#/t/{c}/tema'],
  ['knowledge', '/press/studio/#/t/{c}/conhecimento'],
  ['plugins', '/press/studio/#/t/{c}/plugins'],
  ['conversations', '/press/studio/#/t/{c}/conversas', { act: clickFirst('[data-act="open-conv"]') }],
  ['leads', '/press/studio/#/t/{c}/leads'],
  ['board', '/press/studio/#/t/{c}/quadro'],
  ['runs', '/press/studio/#/t/{c}/execucoes'],
  ['observability', '/press/studio/#/t/{c}/observabilidade'],
  ['people', '/press/studio/#/t/{c}/pessoas'],
  ['limits', '/press/studio/#/t/{c}/politica'],
  ['versions', '/press/studio/#/t/{c}/versoes'],
  ['tenant-audit', '/press/studio/#/t/{c}/auditoria'],
  ['global-plugins', '/press/studio/#/g/plugins'],
  // The installation has no Enterprise key, so the screens below show the Community state as it is.
  ['global-plugins-sso', '/press/studio/#/g/plugins', { act: scrollToCard('sso_oidc'), quick: true }],
  ['global-roles', '/press/studio/#/g/papeis'],
  ['global-models', '/press/studio/#/g/modelos'],
  ['global-license', '/press/studio/#/g/licenca'],
  ['global-users', '/press/studio/#/g/usuarios'],
  ['global-audit', '/press/studio/#/g/auditoria'],
  ['global-audit-export', '/press/studio/#/g/auditoria', { act: clickFirst('[data-act="audit-export"][data-format="csv"]'), quick: true }],
  ['import-blueprint', '/press/studio/#/', { act: clickFirst('[data-act="import"]'), quick: true }],
  ['export-yaml', '/press/studio/#/t/{c}/resumo', { act: clickFirst('[data-act="export"]'), quick: true }],
  ['global-usage', '/press/studio/#/g/uso'],
  ['chat', '/c/{c}', { signedOut: true, act: clickText(ANSWERABLE) }],
]
/** Taken only with --enterprise, on a server with an Enterprise key. */
const SHOTS_EE = [
  ['login-ee', '/press/studio/', { signedOut: true }],
  ['global-plugins-sso-ee', '/press/studio/#/g/plugins', { act: scrollToCard('sso_oidc'), quick: true }],
  ['global-roles-ee', '/press/studio/#/g/papeis'],
  ['global-license-ee', '/press/studio/#/g/licenca'],
  ['global-audit-ee', '/press/studio/#/g/auditoria'],
  ['chat-ee', '/c/{c}-white', { signedOut: true, act: clickText(ANSWERABLE) }],
]
if (args.enterprise) SHOTS.push(...SHOTS_EE)

const chromePath = process.env.CHROME_PATH ?? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync)
if (!chromePath) { console.error('Chrome not found: set CHROME_PATH'); process.exit(1) }
const profile = mkdtempSync(join(tmpdir(), 'press-shots-'))
const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', '--window-size=1440,900'], { stdio: 'ignore' })
let cleaned = false
const cleanup = () => { if (cleaned) return; cleaned = true; chrome.kill(); try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch {} }
process.on('exit', cleanup)

let port
for (let i = 0; i < 100 && !port; i++) { try { port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]) } catch { await sleep(100) } }
// The Chrome this script started writes its debugging port to its own profile folder: a port number, nothing else.
if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('Chrome did not start'); process.exit(1) }
const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
let seq = 0
const waiting = new Map()
ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && waiting.has(m.id)) { const [ok, no] = waiting.get(m.id); waiting.delete(m.id); m.error ? no(new Error(m.error.message)) : ok(m.result) } }
const cdp = (method, params = {}) => new Promise((ok, no) => { const id = ++seq; waiting.set(id, [ok, no]); ws.send(JSON.stringify({ id, method, params })) })
const evaluate = async expression => (await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value
/** Runs a fixed page function with `args` as values, on the page's global object. */
async function call(fn, ...args) {
  const { result: global } = await cdp('Runtime.evaluate', { expression: 'globalThis' })
  return (await cdp('Runtime.callFunctionOn', { objectId: global.objectId, functionDeclaration: fn, arguments: args.map(value => ({ value })), returnByValue: true })).result?.value
}

await cdp('Page.enable'); await cdp('Runtime.enable')
await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

async function go(url) {
  await cdp('Page.navigate', { url })
  await settle()
}

// The page renders after its API calls: wait until its text stops changing.
async function settle(quiet = 3, tries = 60) {
  let last = '', same = 0
  for (let i = 0; i < tries && same < quiet; i++) {
    await sleep(250)
    const now = await evaluate('document.readyState + (document.body?.innerText ?? "")').catch(() => '')
    same = now === last && now.length > 20 ? same + 1 : 0
    last = now
  }
}

mkdirSync(out, { recursive: true })
for (const lang of langs) {
  mkdirSync(join(out, lang), { recursive: true })
  for (const [name, path, opts = {}] of SHOTS) {
    if (only && !only.has(name)) continue
    await go(`${base}/press/studio/`)
    await call(SIGN_IN, lang, opts.signedOut ? null : token)
    // A query string makes every capture a full page load, so the stored token and language are read.
    const [page, hash = ''] = path.replaceAll('{c}', CLIENT[lang]).split('#')
    await go(`${base}${page}?shot=${name}-${lang}${hash ? `#${hash}` : ''}`)
    if (opts.act) {
      // The public chat allows 20 messages a minute: a page that has not drawn its buttons yet gets one more try.
      if (!await call(...opts.act)) { await sleep(5000); await go(`${base}${page}?shot=${name}-${lang}-again${hash ? `#${hash}` : ''}`) }
      if (!await call(...opts.act)) console.warn(`${lang}/${name}: nothing to click`)
      // A real model streams for a few seconds: wait until the text is quiet for 3 seconds.
      if (opts.quick) { await sleep(1500); await settle(3, 40) } else { await sleep(1500); await settle(12, 240) }
    }
    const { data } = await cdp('Page.captureScreenshot', { format: 'webp', quality: 80 })
    writeFileSync(join(out, lang, `${name}.webp`), Buffer.from(data, 'base64'))
    console.log(`${lang}/${name}.webp`)
  }
}
if (args.enterprise) {
  for (const slug of new Set(Object.values(CLIENT))) await api('DELETE', `/tenants/${slug}-white`, null, token).catch(e => console.warn(e.message))
}
ws.close()
cleanup()
