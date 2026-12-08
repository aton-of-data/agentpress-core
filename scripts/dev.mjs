#!/usr/bin/env node
// One command to run the product locally (config/product.yaml names it):
//   pnpm dev            demo clients + fake business API (default)
//   pnpm dev --prod     production mode (no demo API, no private URLs)
//   pnpm dev --offline  no model calls at all
//
// It checks Node, installs dependencies when missing, creates .env from
// .env.example, loads .env, shows which AI providers have a key, starts the
// harness and prints the Studio URL with the admin token.
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createConnection } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUN_MIN, bunOk, bunVersion, isBun, serverRuntime } from './runtime.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(root)
// config/product.yaml, read without a YAML parser: dependencies may not be installed yet.
const field = key => new RegExp(`^${key}:\\s*([^\\s#][^#]*?)\\s*(?:#.*)?$`, 'm').exec(existsSync('config/product.yaml') ? readFileSync('config/product.yaml', 'utf8') : '')?.[1]
const PRODUCT = { name: field('name') ?? 'AgentPress', home: field('home') ?? 'agentpress' }
const args = process.argv.slice(2)
const flag = f => args.includes(f)
const c = (code, s) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s)
const say = (s = '') => console.log(s)

// ── Node ────────────────────────────────────────────────────────────────────
// Under Bun, process.versions.node is Bun's own claim, so the Bun version is checked instead.
const [maj, min] = process.versions.node.split('.').map(Number)
if (isBun) {
  if (!bunOk(bunVersion())) { say(c(31, `Bun ${bunVersion()} is too old: this project targets Bun ${BUN_MIN}+ (docs/bun.md).`)); process.exit(1) }
} else if (!(maj >= 24 || (maj === 22 && min >= 19))) {
  say(c(31, `Node ${process.versions.node} is too old: ${PRODUCT.name} needs 22.19+ (see .nvmrc).`))
  say('  nvm install && nvm use      # or: fnm use / volta install node@22')
  process.exit(1)
}

// ── dependencies ────────────────────────────────────────────────────────────
if (!existsSync('node_modules/.bin/dsh')) {
  say(c(36, '→ installing dependencies (first run)…'))
  const pnpm = spawnSync('pnpm', ['--version'], { stdio: 'ignore' }).status === 0 ? ['pnpm'] : ['corepack', 'pnpm']
  const r = spawnSync(pnpm[0], [...pnpm.slice(1), 'install'], { stdio: 'inherit' })
  if (r.status !== 0) { say(c(31, 'pnpm install failed. Install pnpm: `corepack enable` or `npm i -g pnpm`.')); process.exit(1) }
}

// ── .env ────────────────────────────────────────────────────────────────────
if (!existsSync('.env') && existsSync('.env.example')) {
  copyFileSync('.env.example', '.env')
  say(c(36, '→ created .env from .env.example — add a provider key there to use a real model.'))
}
if (existsSync('.env')) process.loadEnvFile('.env')

// ── Postgres ────────────────────────────────────────────────────────────────
const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL
if (!dbUrl) {
  say(c(31, `DATABASE_URL is not set: ${PRODUCT.name} stores everything in Postgres.`))
  say('  docker compose up -d postgres')
  say('  echo DATABASE_URL=postgresql://press:press@localhost:5432/press >> .env')
  process.exit(1)
}
// The local database from docker-compose.yml: start it (a no-op when it already runs).
// Skipped when something already answers on that port (a Homebrew Postgres, or the container
// already up), so a stopped or hung Docker does not block the start.
const pgUp = await new Promise(resolve => {
  const u = new URL(dbUrl)
  const s = createConnection({ host: u.hostname, port: Number(u.port || 5432), timeout: 1000 }, () => { s.destroy(); resolve(true) })
  s.on('error', () => resolve(false)).on('timeout', () => { s.destroy(); resolve(false) })
})
if (!pgUp && /@(localhost|127\.0\.0\.1)(:5432)?\//.test(dbUrl) && spawnSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 }).status === 0) {
  say(c(36, '→ starting local Postgres (docker compose)…'))
  const r = spawnSync('docker', ['compose', 'up', '-d', '--wait', 'postgres'], { stdio: 'inherit' })
  if (r.status !== 0) { say(c(31, 'docker compose could not start Postgres.')); process.exit(1) }
}

const env = { ...process.env, DSH_HOME: root }
if (flag('--offline')) { env.PRESS_LLM_MODE = 'offline'; env.PRESS_DEMO = env.PRESS_DEMO ?? '1' }
else if (!flag('--prod')) env.PRESS_DEMO = env.PRESS_DEMO ?? '1'

// ── providers ───────────────────────────────────────────────────────────────
const require = createRequire(join(root, 'packages/core/package.json'))
const { loadCatalog } = require('./src/providers.cjs')
let catalog
try { catalog = loadCatalog({ env }) } catch (e) { say(c(31, `config/providers.yaml: ${e.message}`)); process.exit(1) }
say()
say(c(1, PRODUCT.name) + c(2, `  ${flag('--prod') ? 'production' : flag('--offline') ? 'offline demo' : 'demo'} mode`))
for (const p of catalog.providers) {
  say(`  ${p.available ? c(32, '●') : c(2, '○')} ${p.label.padEnd(28)} ${p.available ? p.models.map(m => m.id).join(', ') : c(2, `set ${p.apiKeyEnv ?? 'enabled: true'}`)}`)
}
if (env.PRESS_LLM_MODE === 'offline' || !catalog.available.length) say(c(33, '  offline: no model calls; answers quote the knowledge base.'))
else say(c(2, `  tiers → econômico: ${catalog.tiers.small}, avançado: ${catalog.tiers.large}`))
say()

// ── run ─────────────────────────────────────────────────────────────────────
const port = env.PRESS_PORT ?? '8787'
const host = env.PRESS_HOST ?? '127.0.0.1'
const base = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`
const harnessArgs = ['--profile', 'press', ...args.filter(a => !a.startsWith('--') || a === '--dump-config')]
let harness = [join(root, 'node_modules/.bin/dsh'), harnessArgs]
if (serverRuntime(args, process.env) === 'bun') {
  // The real entry of the harness package, from its own `bin`: .bin/dsh has a Node shebang.
  const pkgDir = join(root, 'node_modules/@deepseek-ai/dsh')
  const bin = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).bin
  harness = [isBun ? process.execPath : (process.env.PRESS_BUN_BIN || 'bun'), [join(pkgDir, typeof bin === 'string' ? bin : bin.dsh), ...harnessArgs]]
  say(c(33, '  Bun server mode is experimental: the harness uses Node internals Bun lacks, so it may not start. See docs/bun.md.'))
}
const child = spawn(harness[0], harness[1], { env, stdio: ['inherit', 'pipe', 'pipe'] })
child.on('error', e => { say(c(31, `cannot start ${harness[0]}: ${e.message}`)); process.exit(1) })

let announced = false
const announce = () => {
  if (announced) return
  announced = true
  const tokenFile = `${env.PRESS_DATA_DIR ?? 'data'}/admin-token.txt`
  const token = env.PRESS_ADMIN_TOKEN || (existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : '')
  say()
  say(c(1, '  Studio  ') + `${base}/press/studio/`)
  if (token) say(c(1, '  Token   ') + token)
  else if (env.PRESS_ADMIN_EMAIL && env.PRESS_ADMIN_PASSWORD) say(c(1, '  Sign in ') + `${env.PRESS_ADMIN_EMAIL} with PRESS_ADMIN_PASSWORD`)
  else say(c(1, '  Token   ') + c(2, `no new token: the database already has users (sign in, or set PRESS_ADMIN_TOKEN)`))
  say(c(1, '  Chat    ') + `${base}/c/${PRODUCT.home}`)
  say(c(2, '  Ctrl+C to stop'))
  say()
}
const pipe = (from, to) => from.on('data', d => { to.write(d); if (/press: ready/.test(String(d))) announce() })
pipe(child.stdout, process.stdout)
pipe(child.stderr, process.stderr)
// Some harness builds log nothing on ready: probe the health route instead.
const probe = setInterval(async () => {
  const ok = await fetch(`${base}/press/health`).then(r => r.status < 500).catch(() => false)
  if (ok) { clearInterval(probe); setTimeout(announce, 300) }
}, 700)
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
child.on('exit', code => { clearInterval(probe); process.exit(code ?? 0) })
