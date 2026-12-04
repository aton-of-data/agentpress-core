// Vercel Function entry: runs the AgentPress host (the dsh process) next to this
// function and proxies every request to it, streaming (SSE) included.
//
// With Fluid compute an instance serves many requests and stays warm, so the
// host boots once per instance (about a second) and is reused. All durable
// state is in Postgres (Neon); this instance only keeps caches and live agent
// sessions, which are rebuilt from the conversation history when needed.
import { spawn } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, symlinkSync } from 'node:fs'
import http from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PRESS_INTERNAL_PORT) || 3787
const TMP = process.env.PRESS_TMP || '/tmp'
// The bundle is read-only; dsh writes small files into its home (settings, ids).
// Its home is a writable directory whose entries link back to the bundle.
const HOME = join(TMP, 'press-home')
const DATA = join(TMP, 'press-data')

let booting
let child

function prepareHome() {
  mkdirSync(HOME, { recursive: true })
  mkdirSync(DATA, { recursive: true })
  // dsh rewrites the profile root (profiles/<name>/cordis.yml) at boot: a writable copy.
  const WRITABLE = new Set(['profiles'])
  for (const name of readdirSync(ROOT)) {
    if (name === 'index.mjs' || name === '.vc-config.json' || name.endsWith('.cjs')) continue
    const target = join(HOME, name)
    if (existsSync(target)) continue
    if (WRITABLE.has(name)) { cpSync(join(ROOT, name), target, { recursive: true }); chmodTree(target) }
    else symlinkSync(join(ROOT, name), target)
  }
}

function chmodTree(p) {
  chmodSync(p, 0o755)
  for (const e of readdirSync(p, { withFileTypes: true })) {
    const c = join(p, e.name)
    if (e.isDirectory()) chmodTree(c)
    else chmodSync(c, 0o644)
  }
}

/** Ready = boot finished (admin, plugins, first-boot seed), not just listening. */
async function healthy() {
  return new Promise(resolve => {
    const r = http.get({ host: '127.0.0.1', port: PORT, path: '/press/health', timeout: 1500 }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', d => { body += d })
      res.on('end', () => { try { resolve(JSON.parse(body).ready !== false) } catch { resolve(false) } })
    })
    r.on('error', () => resolve(false))
    r.on('timeout', () => { r.destroy(); resolve(false) })
  })
}

function boot() {
  if (booting) return booting
  booting = (async () => {
    prepareHome()
    const env = {
      ...process.env,
      DSH_HOME: HOME, HOME: TMP,
      PRESS_HOST: '127.0.0.1', PRESS_PORT: String(PORT), PRESS_DATA_DIR: DATA,
      // Vercel's edge sets X-Forwarded-For to the real client address.
      PRESS_TRUST_PROXY: '1',
      NODE_ENV: 'production',
    }
    delete env.PRESS_DEMO
    delete env.PRESS_AUTH_DISABLED
    // Node internals through --expose-internals instead of dsh's native V8 lookup,
    // which does not recognize Vercel's Node build (see require-builtin-shim.cjs).
    const flags = process.env.PRESS_NATIVE_REQUIRE_BUILTIN === '1' ? [] : ['--expose-internals', '--require', join(ROOT, 'require-builtin-shim.cjs')]
    child = spawn(process.execPath, [...flags, join(HOME, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), '--profile', 'press'], { cwd: HOME, env, stdio: ['ignore', 'inherit', 'inherit'] })
    child.on('exit', code => { console.error(`press host exited (${code}); the next request starts it again`); booting = undefined; child = undefined })
    // The first boot seeds the starter clients (knowledge embeddings included): keep
    // this request open until it is done, so the instance is not frozen mid-seed.
    const until = Date.now() + 120_000
    while (Date.now() < until) {
      if (!child) throw new Error('press host exited while starting')
      if (await healthy()) return
      await new Promise(r => setTimeout(r, 150))
    }
    throw new Error('press host did not start in time')
  })()
  booting.catch(() => { booting = undefined; child?.kill() })
  return booting
}

/** Routes rewrite to this function with the original path in `__p`. */
function originalPath(reqUrl) {
  const u = new URL(reqUrl, 'http://x')
  const p = u.searchParams.get('__p')
  if (!p) return u.pathname + u.search
  u.searchParams.delete('__p')
  const q = u.searchParams.toString()
  return (p.startsWith('/') ? p : `/${p}`) + (q ? `?${q}` : '')
}

const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'te', 'trailer'])

export default async function handler(req, res) {
  try {
    await boot()
  } catch (e) {
    res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '3' })
    return res.end(JSON.stringify({ error: 'iniciando; tente de novo em instantes', detail: String(e?.message ?? e) }))
  }
  const headers = {}
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v
  await new Promise(resolve => {
    const up = http.request({ host: '127.0.0.1', port: PORT, method: req.method, path: originalPath(req.url), headers }, ur => {
      const out = {}
      for (const [k, v] of Object.entries(ur.headers)) if (!HOP.has(k)) out[k] = v
      res.writeHead(ur.statusCode ?? 502, out)
      // SSE: send bytes as they come.
      if (String(ur.headers['content-type'] ?? '').startsWith('text/event-stream')) res.flushHeaders?.()
      ur.pipe(res)
      ur.on('end', resolve)
      ur.on('error', resolve)
    })
    up.on('error', e => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'host indisponível', detail: String(e?.message ?? e) }))
      resolve()
    })
    req.on('aborted', () => up.destroy())
    req.pipe(up)
  })
}
