// `doctor`: what a project needs to run, each check with a fix. Probes are injectable so a
// test can fake the machine; the defaults look at the real one. Secrets are never printed:
// provider variables by NAME only, the database URL as host:port/name.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createConnection, createServer } from 'node:net'
import { join } from 'node:path'
import { PROVIDERS, effectiveEnv, providersSet, readProduct } from './project.mjs'
import { out, say } from './ui.mjs'

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: opts.timeout ?? 10_000, cwd: opts.cwd, env: opts.env ?? process.env })
  return { ok: r.status === 0, status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', missing: r.error?.code === 'ENOENT' }
}

export const defaultProbes = {
  node: () => process.versions.node,
  run,
  tcp: (host, port, timeout = 1500) => new Promise(resolve => {
    const s = createConnection({ host, port, timeout }, () => { s.destroy(); resolve(true) })
    s.on('error', () => resolve(false)).on('timeout', () => { s.destroy(); resolve(false) })
  }),
  portFree: (port, host = '127.0.0.1') => new Promise(resolve => {
    const s = createServer()
    s.once('error', e => resolve(e.code === 'EADDRINUSE' ? false : true))
    s.listen(port, host, () => s.close(() => resolve(true)))
  }),
  /** Connect and look for pgvector. `skipped` when the project has no `pg` installed yet. */
  async pg(root, url) {
    let pg
    try { pg = createRequire(join(root, 'packages/core/package.json'))('pg') } catch { return { skipped: true } }
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 4000 })
    try {
      await client.connect()
      const installed = (await client.query("SELECT 1 FROM pg_extension WHERE extname = 'vector'")).rowCount > 0
      const available = installed || (await client.query("SELECT 1 FROM pg_available_extensions WHERE name = 'vector'")).rowCount > 0
      return { connected: true, installed, available }
    } catch (e) {
      return { connected: false, code: e.code, reason: e.code === '28P01' ? 'authentication failed' : e.code === '3D000' ? 'database does not exist' : (e.message ?? 'error').replace(/postgres(ql)?:\/\/\S+/g, '<url>') }
    } finally { await client.end().catch(() => {}) }
  },
}

// Same helper as scripts/runtime.mjs: this package is published alone, so it cannot import from scripts/.
const isBun = typeof globalThis.Bun !== 'undefined'
export const BUN_MIN = '1.2.0'
/** Path to a Node binary for `--check` and `--test`: process.execPath on Node, PRESS_NODE_BIN or `node` on Bun. */
export const nodeBin = ({ bun = isBun, execPath = process.execPath, env = process.env } = {}) => (bun ? (env.PRESS_NODE_BIN || 'node') : execPath)
export const bunOk = v => { const a = String(v).split('.').map(n => parseInt(n, 10) || 0), b = BUN_MIN.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i] } return true }
export const nodeOk = v => { const [maj, min] = v.split('.').map(Number); return maj >= 24 || (maj === 22 && min >= 19) }
const where = u => `${u.hostname}:${u.port || 5432}${u.pathname}`

/**
 * @returns {Promise<{ id: string, status: 'ok'|'warn'|'fail', label: string, detail?: string, fix?: string }[]>}
 */
export async function doctor({ root, env = process.env, probes = {} }) {
  const p = { ...defaultProbes, ...probes }
  const res = []
  const add = (id, status, label, detail, fix) => res.push({ id, status, label, ...(detail ? { detail } : {}), ...(fix ? { fix } : {}) })

  const node = p.node()
  if (isBun && !probes.node) bunOk(globalThis.Bun.version) ? add('node', 'ok', `Bun ${globalThis.Bun.version}`) : add('node', 'fail', `Bun ${globalThis.Bun.version} is too old`, `this project targets Bun ${BUN_MIN} or newer`, 'bun upgrade')
  else nodeOk(node) ? add('node', 'ok', `Node ${node}`) : add('node', 'fail', `Node ${node} is too old`, 'needs 22.19 or newer (24 works)', 'nvm install 22 && nvm use   # or: fnm use / volta install node@22')

  const pnpm = p.run('pnpm', ['--version'])
  if (pnpm.ok) add('pnpm', 'ok', `pnpm ${pnpm.stdout.trim()}`)
  else if (p.run('corepack', ['--version']).ok) add('pnpm', 'warn', 'pnpm not on PATH, corepack is', undefined, 'corepack enable')
  else add('pnpm', 'fail', 'pnpm not found', undefined, 'corepack enable   # or: npm i -g pnpm')

  if (!root) {
    add('project', 'fail', 'not inside an AgentPress project', 'config/product.yaml not found here or above', 'agentpress new my-app   # or cd into a project')
    return res
  }

  const product = readProduct(root)
  if (!product.problems.length) add('product', 'ok', `config/product.yaml: ${product.data.name} (home ${product.data.home}${product.data.timezone ? `, ${product.data.timezone}` : ''})`)
  else add('product', 'fail', 'config/product.yaml is not valid', product.problems.join('; '), 'edit config/product.yaml (see docs/product.md)')

  const envFile = existsSync(join(root, '.env'))
  envFile ? add('env', 'ok', '.env present') : add('env', 'warn', '.env missing', undefined, 'cp .env.example .env   # `agentpress dev` also creates it')
  const vars = effectiveEnv(root, env)
  const set = providersSet(vars)
  if (set.length) add('providers', 'ok', `provider variables set: ${set.map(s => s.name).join(', ')}`)
  else add('providers', 'warn', 'no provider variable set: the app runs offline (answers quote the knowledge base)', `names: ${Object.values(PROVIDERS).map(x => x.key).join(', ')}`, 'put one key in .env, for example DEEPSEEK_API_KEY=')

  const docker = p.run('docker', ['info'], { timeout: 8000 })
  const dockerUp = docker.ok

  const dbUrl = vars.DATABASE_URL || vars.POSTGRES_URL
  let pgUp = false
  if (!dbUrl) add('postgres', 'fail', 'DATABASE_URL is not set', undefined, 'add DATABASE_URL=postgresql://press:press@localhost:5432/press to .env')
  else {
    let u
    try { u = new URL(dbUrl) } catch { /* handled below */ }
    if (!u || !/^postgres(ql)?:$/.test(u.protocol)) add('postgres', 'fail', 'DATABASE_URL is not a postgres:// URL', undefined, 'fix DATABASE_URL in .env')
    else {
      const reach = await p.tcp(u.hostname, Number(u.port || 5432))
      if (!reach) {
        add('postgres', 'fail', `Postgres not reachable at ${u.hostname}:${u.port || 5432}`, undefined, dockerUp ? 'docker compose up -d postgres   # `agentpress dev` does it too' : 'start Postgres with pgvector (docker compose up -d postgres) or point DATABASE_URL at one')
      } else {
        const info = await p.pg(root, dbUrl)
        if (info.skipped) { pgUp = true; add('postgres', 'ok', `Postgres reachable at ${where(u)}`, 'login and pgvector not checked: dependencies are not installed yet', 'pnpm install') }
        else if (!info.connected) add('postgres', 'fail', `Postgres at ${where(u)} refused the connection`, info.reason, info.code === '3D000' ? `createdb ${u.pathname.slice(1)}   # or change the name in DATABASE_URL` : 'check the user and password in DATABASE_URL')
        else {
          pgUp = true
          add('postgres', 'ok', `Postgres reachable at ${where(u)}`)
          if (info.installed) add('pgvector', 'ok', 'pgvector extension installed')
          else if (info.available) add('pgvector', 'ok', 'pgvector extension available', 'created on first start')
          else add('pgvector', 'fail', 'pgvector extension not available on this server', undefined, 'use the pgvector image (docker compose up -d postgres) or a host with the vector extension (Neon, Supabase, RDS)')
        }
      }
    }
  }
  if (dockerUp) add('docker', 'ok', 'Docker daemon running')
  else add('docker', pgUp ? 'ok' : 'warn', docker.missing ? 'Docker not installed' : 'Docker not running', pgUp ? 'not needed: Postgres is already reachable' : undefined, pgUp ? undefined : 'install or start Docker Desktop, or use a Postgres you already have')

  const port = Number(vars.PRESS_PORT || 8787), host = vars.PRESS_HOST || '127.0.0.1'
  if (!Number.isInteger(port) || port < 1 || port > 65535) add('port', 'fail', `PRESS_PORT is not a port: ${vars.PRESS_PORT}`, undefined, 'set PRESS_PORT=8787 in .env')
  else if (await p.portFree(port, host)) add('port', 'ok', `port ${port} is free`)
  else add('port', 'warn', `port ${port} is in use`, 'the app may already be running, or another program has it', 'stop it, or set PRESS_PORT to another port in .env')

  if (!existsSync(join(root, 'node_modules'))) add('architecture', 'warn', 'architecture test skipped: dependencies are not installed', undefined, 'pnpm install')
  else {
    const t = p.run(nodeBin(), ['--test', 'test/architecture.test.mjs'], { cwd: root, timeout: 120_000 })
    t.ok ? add('architecture', 'ok', 'architecture test passes (platform rules hold)') : add('architecture', 'fail', 'architecture test fails', (t.stdout.match(/^# fail \d+/m)?.[0] ?? '') + ' ' + (t.stdout.match(/error: '[^\n]{0,160}/)?.[0] ?? ''), 'node --test test/architecture.test.mjs   # read the failing rule; docs/architecture.md')
  }
  return res
}

const tag = { ok: s => out.green(s), warn: s => out.yellow(s), fail: s => out.red(s) }
export function printDoctor(results) {
  for (const r of results) {
    say(`  ${tag[r.status](r.status.toUpperCase().padEnd(4))}  ${r.label}`)
    if (r.detail) say(`        ${out.dim(r.detail)}`)
    if (r.fix && r.status !== 'ok') say(`        fix: ${r.fix}`)
  }
  const f = results.filter(r => r.status === 'fail').length, w = results.filter(r => r.status === 'warn').length
  say()
  say(f ? out.red(`${f} problem${f > 1 ? 's' : ''} to fix${w ? `, ${w} warning${w > 1 ? 's' : ''}` : ''}.`) : w ? out.yellow(`Ready, with ${w} warning${w > 1 ? 's' : ''}.`) : out.green('Everything looks good.'))
  return f ? 1 : 0
}
