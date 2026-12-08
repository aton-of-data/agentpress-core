#!/usr/bin/env node
// Vercel build (Build Output API v3): `node scripts/vercel/build.mjs`.
//
//   .vercel/output/static/          landing (/, when apps/site exists), Studio (/press/studio/), chat (/c/<slug>) on the CDN
//   .vercel/output/functions/press-host.func/
//                                   the product's host (dsh) + only the packages it loads
//   .vercel/output/config.json      routes: static first, API to the function
//
// Install must be hoisted (no symlinks): vercel.json sets
// `pnpm install --frozen-lockfile --config.node-linker=hoisted`.
// The package allowlist (runtime-packages.json) is what the host loaded in a traced
// run (scripts/vercel/trace-hook.mjs); EXTRA_ROOTS adds lazily loaded model SDKs.
// docs/, markdown, and coding-agent files are refused (scripts/vercel/exclude.mjs).
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isExcludedFromProd, leakedProdPaths } from './exclude.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const OUT = join(ROOT, '.vercel/output')
const STATIC = join(OUT, 'static')
const FUNC = join(OUT, 'functions/press-host.func')
const MAX_BYTES = 240 * 1024 * 1024
// The product (config/product.yaml) and the landing page as the host sees it: the same two modules.
const { PRODUCT } = await import(pathToFileURL(join(ROOT, 'packages/core/src/product.js')).href)
const { ANALYTICS_STUB, discoverSite } = await import(pathToFileURL(join(ROOT, 'packages/core/src/site.js')).href)
const SITE_DIR = join(ROOT, 'apps/site')
const site = discoverSite(SITE_DIR)

const env = process.env
const siteUrl = (env.SITE_URL || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : env.VERCEL_URL ? `https://${env.VERCEL_URL}` : 'http://localhost:3000')).replace(/\/+$/, '')
const today = new Date().toISOString().slice(0, 10)
const log = (...a) => console.log(`[${PRODUCT.service} build]`, ...a)

rmSync(OUT, { recursive: true, force: true })
mkdirSync(STATIC, { recursive: true })
mkdirSync(FUNC, { recursive: true })

// ── static ──────────────────────────────────────────────────────────────────
const fill = s => s.replaceAll('__SITE_URL__', siteUrl).replaceAll('__BUILD_DATE__', today)
const prodFilter = src => !isExcludedFromProd(relative(ROOT, src))
// apps/site, when the product has one, holds the landing and its generated sections (scripts/site/build.mjs).
function copySite(dir, rel = '') {
  for (const f of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const name = rel ? `${rel}/${f.name}` : f.name
    if (isExcludedFromProd(name)) continue
    const src = join(dir, name)
    if (f.isDirectory()) { mkdirSync(join(STATIC, name), { recursive: true }); copySite(dir, name) }
    else if (/\.(html|txt|xml)$/.test(f.name)) writeFileSync(join(STATIC, name), fill(readFileSync(src, 'utf8')))
    else cpSync(src, join(STATIC, name), { filter: prodFilter })
  }
}
if (existsSync(SITE_DIR)) copySite(SITE_DIR)
cpSync(join(ROOT, 'apps/studio'), join(STATIC, 'press/studio'), { recursive: true, filter: prodFilter })
// The product's name goes into the Studio pages (the host does the same when it serves them).
const studioIndex = join(STATIC, 'press/studio/index.html')
writeFileSync(studioIndex, readFileSync(studioIndex, 'utf8').replaceAll('__PRODUCT_NAME__', PRODUCT.name.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)))
cpSync(join(ROOT, 'apps/web'), join(STATIC, 'c/_'), { recursive: true, filter: prodFilter })
// The translation engine is the core's own file: Studio and the chat page load the very module the host runs.
for (const dir of ['press/studio', 'c/_']) cpSync(join(ROOT, 'packages/core/src/i18n-text.js'), join(STATIC, dir, 'i18n-text.js'))
// Web Analytics only on Vercel: /_vercel/insights/script.js is served by the platform
// after Analytics is enabled. The source file stays off for local and on-prem.
const analyticsOff = 'const ENABLED = false // vercel-build: set true'
const analyticsFile = join(STATIC, 'analytics.js')
if (!existsSync(analyticsFile)) writeFileSync(analyticsFile, ANALYTICS_STUB) // Studio and the chat page import it
else {
  const analyticsJs = readFileSync(analyticsFile, 'utf8')
  if (!analyticsJs.includes(analyticsOff)) { console.error('analytics.js is missing the Vercel enable marker'); process.exit(1) }
  writeFileSync(analyticsFile, analyticsJs.replace(analyticsOff, 'const ENABLED = true // vercel-build: set true'))
}

// ── function: app files ─────────────────────────────────────────────────────
const copy = (rel, filter) => cpSync(join(ROOT, rel), join(FUNC, rel), {
  recursive: true, dereference: true, filter: src => prodFilter(src) && (!filter || filter(src)),
})
copy('package.json')
copy('packages/core/package.json')
copy('packages/core/src')
copy('plugins', src => !src.includes('/node_modules'))
if (existsSync(join(ROOT, 'ee'))) copy('ee', src => !src.includes('/node_modules'))
copy('apps')
copy('config')
// The catalogs GET /press/v1/i18n/<locale> serves (core; plugins' own are inside plugins/). The to-do lists of `pnpm i18n` stay out.
copy('locales', src => !src.endsWith('.missing.json'))
copy('profiles')
mkdirSync(join(FUNC, 'blueprints'), { recursive: true })
for (const f of readdirSync(join(ROOT, 'blueprints')).filter(f => /\.ya?ml$/.test(f))) copy(`blueprints/${f}`)
// Eval suites that managed blueprints point to (evals_file).
if (existsSync(join(ROOT, 'evals'))) for (const f of readdirSync(join(ROOT, 'evals')).filter(f => f.endsWith('.evals.yaml'))) copy(`evals/${f}`)
// The profile root is gitignored (dsh writes it); it is only an empty entry list.
if (!existsSync(join(FUNC, 'profiles/press/cordis.yml'))) writeFileSync(join(FUNC, 'profiles/press/cordis.yml'), '[]\n')
cpSync(join(ROOT, 'scripts/vercel/handler.mjs'), join(FUNC, 'index.mjs'))
cpSync(join(ROOT, 'scripts/vercel/require-builtin-shim.cjs'), join(FUNC, 'require-builtin-shim.cjs'))

// ── function: node_modules (allowlist) ───────────────────────────────────────
const NM = join(ROOT, 'node_modules')
if (existsSync(join(NM, '.pnpm')) && lstatSync(join(NM, '@deepseek-ai/dsh')).isSymbolicLink()) {
  console.error('node_modules is pnpm-isolated (symlinks). Install hoisted: pnpm install --config.node-linker=hoisted')
  process.exit(1)
}
const patterns = JSON.parse(readFileSync(join(ROOT, 'scripts/vercel/runtime-packages.json'), 'utf8'))
const exact = new Set(patterns.filter(p => !p.endsWith('*')))
const prefixes = patterns.filter(p => p.endsWith('*')).map(p => p.slice(0, -1))
// Model SDKs load lazily (per provider), so a traced run may not have touched them.
const EXTRA_ROOTS = ['@earendil-works/pi-ai', '@deepseek-ai/dsh-llm-pi-ai', '@deepseek-ai/dsh-llm', 'pg']
const DENY = /^(onnxruntime-|@huggingface\/|sharp$|@img\/|@deepseek-ai\/libreoffice-kit|sherpa-onnx|node-pty$|typescript$)/

const pkgJson = dir => { try { return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) } catch { return undefined } }
/** Node-style lookup of `name` from `dir` upward. */
function resolvePkg(name, fromDir) {
  for (let d = fromDir; d.startsWith(ROOT); d = dirname(d)) {
    const c = join(d, 'node_modules', name)
    if (existsSync(join(c, 'package.json'))) return c
    if (d === ROOT) break
  }
  return undefined
}
// Closure of EXTRA_ROOTS' runtime dependencies.
for (const root of EXTRA_ROOTS) {
  const stack = [resolvePkg(root, ROOT)].filter(Boolean)
  const seen = new Set()
  while (stack.length) {
    const dir = stack.pop()
    if (seen.has(dir)) continue
    seen.add(dir)
    const pj = pkgJson(dir)
    if (!pj || DENY.test(pj.name)) continue
    exact.add(pj.name)
    for (const dep of Object.keys({ ...pj.dependencies, ...pj.optionalDependencies })) {
      const d = resolvePkg(dep, dir)
      if (d) stack.push(d)
    }
  }
}
const wanted = name => !DENY.test(name) && (exact.has(name) || prefixes.some(p => name.startsWith(p)))

let bytes = 0, packages = 0
const sizeOf = dir => {
  let t = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isSymbolicLink()) continue
    t += e.isDirectory() ? sizeOf(p) : statSync(p).size
  }
  return t
}
/** Copy wanted packages of one node_modules folder, then their nested node_modules. */
function copyModules(nmDir) {
  if (!existsSync(nmDir)) return
  for (const e of readdirSync(nmDir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue
    if (e.name.startsWith('@') && e.isDirectory()) {
      for (const s of readdirSync(join(nmDir, e.name), { withFileTypes: true })) visit(join(nmDir, e.name, s.name), `${e.name}/${s.name}`, s)
    } else visit(join(nmDir, e.name), e.name, e)
  }
}
function visit(dir, name, dirent) {
  if (dirent.isSymbolicLink() || !dirent.isDirectory() || !wanted(name)) return
  const dest = join(FUNC, relative(ROOT, dir))
  cpSync(dir, dest, { recursive: true, filter: src => !src.slice(dir.length).includes('/node_modules') && prodFilter(src) })
  bytes += sizeOf(dest)
  packages++
  copyModules(join(dir, 'node_modules'))
}
copyModules(NM)

const appBytes = sizeOf(FUNC) - bytes
log(`function: ${packages} packages, ${(bytes / 1e6).toFixed(1)} MB node_modules + ${(appBytes / 1e6).toFixed(1)} MB app`)
if (bytes + appBytes > MAX_BYTES) { console.error(`function bundle too large (${((bytes + appBytes) / 1e6).toFixed(0)} MB)`); process.exit(1) }

const leaks = [
  ...leakedProdPaths(STATIC).map(p => `static/${p}`),
  ...leakedProdPaths(FUNC).map(p => `functions/press-host.func/${p}`),
]
if (leaks.length) {
  console.error(`[${PRODUCT.service} build] documentation or agent files in the production output:\n` + leaks.join('\n'))
  process.exit(1)
}

writeFileSync(join(FUNC, '.vc-config.json'), JSON.stringify({
  runtime: 'nodejs22.x',
  handler: 'index.mjs',
  launcherType: 'Nodejs',
  shouldAddHelpers: false,
  supportsResponseStreaming: true,
  maxDuration: Number(env.PRESS_MAX_DURATION) || 300,
}, null, 2))

// ── routes ──────────────────────────────────────────────────────────────────
const STUDIO_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
const CHAT_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'"
const SITE_CSP = STUDIO_CSP
const common = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'strict-transport-security': 'max-age=63072000; includeSubDomains; preload', 'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' }
const isolated = { 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin' }
const toHost = '/press-host?__p=/$1'
const reEscape = v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const sections = [...site.sections]
const hasLanding = site.files.has('index.html')
// What the landing serves from the CDN: its root files, its 404 page and its sections (all read from apps/site).
const sitePaths = ['', ...[...site.files].map(reEscape), ...(site.notFound ? ['404\\.html'] : []), ...(sections.length ? [`(?:${sections.join('|')})(?:/.*)?`] : [])]
const siteHeaders = { ...common, 'content-security-policy': SITE_CSP, ...isolated }
writeFileSync(join(OUT, 'config.json'), JSON.stringify({
  version: 3,
  // The only clock on serverless: the kanban worker and the inbox polls run here.
  // Vercel sends Authorization: Bearer $CRON_SECRET; set it in the project env.
  crons: [{ path: '/press/cron/tick', schedule: '* * * * *' }],
  routes: [
    { src: '^/press/studio(?:/.*)?$', headers: { ...common, 'content-security-policy': STUDIO_CSP, ...isolated, 'cache-control': 'no-cache' }, continue: true },
    { src: '^/c/.*$', headers: { ...common, 'content-security-policy': CHAT_CSP }, continue: true },
    ...(hasLanding ? [{ src: `^/(?:${sitePaths.join('|')})$`, headers: { ...siteHeaders, 'cache-control': 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800' }, continue: true }] : []),
    { src: '^/press/studio$', status: 308, headers: { location: '/press/studio/' } },
    // A product without a landing page opens on its Studio.
    ...(hasLanding ? [] : [{ src: '^/$', status: 302, headers: { location: '/press/studio/' } }]),
    ...(sections.length ? [{ src: `^/(${sections.join('|')})(/[a-z0-9-]+)?$`, status: 308, headers: { location: '/$1$2/' } }] : []),
    { handle: 'filesystem' },
    { src: '^/press/studio/?$', dest: '/press/studio/index.html' },
    ...(sections.length ? [
      { src: `^/(${sections.join('|')})/$`, dest: '/$1/index.html' },
      { src: `^/(${sections.join('|')})/([a-z0-9-]+)/$`, dest: '/$1/$2/index.html' },
    ] : []),
    { src: '^/c/[^/]+/?$', dest: '/c/_/chat.html' },
    { src: '^/(press/.*)$', dest: toHost },
    // Unknown public paths get the site's 404 page (API paths keep the function's answer).
    ...(site.notFound ? [{ handle: 'error' }, { src: '^/(?!press/).*$', status: 404, dest: '/404.html', headers: siteHeaders }] : []),
  ],
}, null, 2))
log(`static + routes written for ${siteUrl}`)
