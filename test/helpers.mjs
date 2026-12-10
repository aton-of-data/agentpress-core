// Test doubles: a fake Cordis context and the real HTTP routes on a throwaway node:http server.
import { createServer } from 'node:http'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import { installHttp } from '../packages/core/src/http.js'
import { randomBytes } from 'node:crypto'

/** The test database scripts/test.mjs creates on the docker-compose server, unless TEST_DATABASE_URL says otherwise. */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://press:press@localhost:5432/press_test'

/**
 * The store under test: a PgStore (and pgvector knowledge) in a throwaway
 * schema of TEST_DATABASE_URL.
 */
export async function testStore() {
  const url = TEST_DATABASE_URL
  const { newPool } = await import('../packages/core/src/db.js')
  const { PgStore } = await import('../packages/core/src/pgstore.js')
  const { PgKnowledgeBackend } = await import('../packages/core/src/pgvector.js')
  const schema = `t_${randomBytes(6).toString('hex')}`
  const admin = await newPool({ connectionString: url, max: 1 })
  await admin.query('CREATE EXTENSION IF NOT EXISTS vector')
  await admin.query(`CREATE SCHEMA ${schema}`)
  await admin.end()
  const pool = await newPool({ connectionString: url, options: `-c search_path=${schema},public`, max: 4 })
  const store = new PgStore({ pool })
  await store.init()
  return {
    store, knowledgeBackend: new PgKnowledgeBackend({ pool }),
    close: async () => { await store.auditQueue; await pool.query(`DROP SCHEMA ${schema} CASCADE`); await pool.end() },
  }
}

export function fakeCtx() {
  const routes = []
  const ctx = {
    routes,
    guardFn: undefined,
    tools: { register: () => () => {}, guard: fn => { ctx.guardFn = fn; return () => {} }, schemas: () => [] },
    webServer: { register: r => { routes.push(r); return () => {} }, registerFallback: fn => { ctx.fallback = fn; return () => {} } },
    effect: f => f(),
    on: () => () => {},
    logger: { info() {}, warn() {} },
  }
  return ctx
}

/** A runtime stand-in: the HTTP layer only needs these members. */
export function stubRuntime(overrides = {}) {
  return {
    live: new Map(),
    binding: () => undefined,
    invalidate() {},
    pricing: () => ({}),
    killed: () => false,
    async runTurn({ onEvent }) { onEvent?.({ type: 'done', status: 'completed', reply: 'ok' }); return { status: 'completed', reply: 'ok' } },
    ...overrides,
  }
}

/**
 * Boot the real routes. Returns the base URL, the store, an admin token and a close().
 * @param {{ limits?: object, runtime?: object, http?: object }} [opts]  `http`: extra installHttp dependencies
 */
export async function startApp(opts = {}) {
  const ctx = fakeCtx()
  const { store, knowledgeBackend, close: closeStore } = await testStore()
  const registry = new PluginRegistry(ctx, store, { binding: () => undefined })
  if (knowledgeBackend) {
    const { KnowledgeService } = await import('../packages/core/src/knowledge.js')
    registry.knowledge = new KnowledgeService({ store, registry, backend: knowledgeBackend })
  }
  const runtime = opts.runtime ?? stubRuntime()
  installHttp(ctx, { store, registry, runtime, channels: new Map(), staticRoot: './apps', llmMode: 'offline', publicUrl: 'http://test', limits: opts.limits, jobs: opts.jobs, checkin: opts.checkin, ...opts.http })
  const adminId = await store.upsertUser({ email: 'admin@agentpress.local', name: 'Admin', globalRole: 'platform_admin' })
  const adminToken = await store.issueToken(adminId, 'test')
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname
    const route = ctx.routes.find(r => (r.kind === 'exact' ? path === r.path : path === r.path || path.startsWith(r.path + '/')))
    if (route) return route.handler(req, res)
    if (ctx.fallback) return ctx.fallback(req, res)
    res.writeHead(404); res.end()
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  const api = async (method, path, { token = adminToken, body } = {}) => {
    const res = await fetch(`${base}/press/api${path}`, {
      method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data, headers: res.headers }
  }
  return { base, store, registry, adminId, adminToken, api, close: async () => { await new Promise(r => { server.closeAllConnections?.(); server.close(r) }); await closeStore() } }
}
