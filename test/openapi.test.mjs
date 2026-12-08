// The reference pages cannot drift: the OpenAPI file lists exactly the routes of
// packages/core/src/http.js, and configuration.md names every environment variable
// the core and the dev script read. No database needed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractRoutes } from '../scripts/openapi.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = f => readFileSync(join(root, f), 'utf8')
// js-yaml is a dependency of agentpress-platform, not of the workspace root.
const yaml = createRequire(join(root, 'packages/core/package.json'))('js-yaml')

const METHODS = ['get', 'post', 'put', 'patch', 'delete']
const doc = yaml.load(read('docs/reference/openapi.yaml'))

test('openapi.yaml is OpenAPI 3.1 and parses', () => {
  assert.match(doc.openapi, /^3\.1\./)
  assert.ok(doc.info?.title && doc.info?.version)
  assert.ok(doc.paths && Object.keys(doc.paths).length > 0)
  assert.ok(doc.components?.securitySchemes?.bearer, 'bearer scheme')
  assert.ok(doc.components?.schemas?.Error, 'Error schema')
})

test('every operation has an id, a summary and a response; ids are unique', () => {
  const ids = new Set()
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const m of METHODS.filter(m => item[m])) {
      const op = item[m]
      const at = `${m.toUpperCase()} ${path}`
      assert.ok(op.operationId, `${at}: operationId`)
      assert.ok(!ids.has(op.operationId), `${at}: duplicate operationId ${op.operationId}`)
      ids.add(op.operationId)
      assert.ok(op.summary, `${at}: summary`)
      assert.ok(op.responses && Object.keys(op.responses).length, `${at}: responses`)
    }
  }
})

test('internal $refs resolve', () => {
  const missing = []
  const walk = n => {
    if (Array.isArray(n)) return n.forEach(walk)
    if (n && typeof n === 'object') {
      if (typeof n.$ref === 'string') {
        const target = n.$ref.replace(/^#\//, '').split('/').reduce((o, k) => o?.[k], doc)
        if (target === undefined) missing.push(n.$ref)
      }
      Object.values(n).forEach(walk)
    }
  }
  walk(doc)
  assert.deepEqual(missing, [])
})

test('openapi.yaml lists every route of http.js, and only those, under /press/api and /press/v1', () => {
  const inCode = new Set(extractRoutes().map(r => `${r.method} ${r.openapi}`))
  assert.ok(inCode.size > 100, `expected the route tables to be found, got ${inCode.size}`)
  const inDoc = new Set()
  for (const [path, item] of Object.entries(doc.paths)) {
    if (!/^\/press\/(api|v1)(\/|$)/.test(path)) continue
    for (const m of METHODS.filter(m => item[m])) inDoc.add(`${m.toUpperCase()} ${path}`)
  }
  const undocumented = [...inCode].filter(k => !inDoc.has(k))
  const stale = [...inDoc].filter(k => !inCode.has(k))
  assert.deepEqual(undocumented, [], 'routes in http.js missing from docs/reference/openapi.yaml')
  assert.deepEqual(stale, [], 'routes in openapi.yaml that http.js does not serve')
})

test('the other paths in openapi.yaml are mounted somewhere in the code', () => {
  // Routes registered with `webServer.register({ path })` outside the two tables.
  const sources = ['packages/core/src/http.js', ...pluginFiles()].map(read).join('\n')
  const named = { CALLBACK_PATH: '/press/oauth/callback', SIGNIN_CALLBACK_PATH: '/press/sso/callback' }
  const mounted = new Set([...sources.matchAll(/path:\s*(?:'([^']+)'|(SIGNIN_CALLBACK_PATH|CALLBACK_PATH)\b)/g)].map(m => m[1] ?? named[m[2]]))
  for (const [path, item] of Object.entries(doc.paths)) {
    if (/^\/press\/(api|v1)(\/|$)/.test(path)) continue
    // A route a plugin mounts is documented here even in a product made without that plugin.
    if (item['x-plugin'] && !existsSync(join(root, 'plugins', item['x-plugin']))) continue
    const mount = [...mounted].filter(p => path === p || path.startsWith(p + '/')).length
    assert.ok(mount, `${path} is not mounted by http.js or a plugin (webServer.register)`)
  }
})

test('the admin routes are secured with the bearer scheme and the public ones are not', () => {
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const m of METHODS.filter(m => item[m])) {
      const sec = item[m].security
      if (path.startsWith('/press/api/')) assert.deepEqual(sec, [{ bearer: [] }], `${m} ${path}`)
      if (path.startsWith('/press/v1/')) assert.deepEqual(sec, [], `${m} ${path}`)
    }
  }
})

// ── configuration.md ──────────────────────────────────────────────────────────

/**
 * Names that are read but are not platform settings. Each needs a reason.
 * - NODE_ENV: a Node convention; the core only reads it to refuse PRESS_AUTH_DISABLED in production.
 */
const GENERIC_ENV = new Set(['NODE_ENV'])

function walk(dir, ok) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p, ok))
    else if (ok(p)) out.push(p)
  }
  return out
}

function pluginFiles() {
  return walk(join(root, 'plugins'), p => p.endsWith('.js')).map(p => p.slice(root.length + 1))
}

test('configuration.md names every environment variable the core and scripts/dev.mjs read', () => {
  const files = [...walk(join(root, 'packages/core/src'), p => /\.(js|cjs)$/.test(p)).map(p => p.slice(root.length + 1)), 'scripts/dev.mjs']
  const page = read('docs/reference/configuration.md')
  const used = new Map()
  for (const f of files) {
    // `process.env.X`, `env.X` (an env passed in) and the names in `env['X']`.
    for (const m of read(f).matchAll(/\benv\.([A-Z][A-Z0-9_]+)\b|\benv\[\s*'([A-Z][A-Z0-9_]+)'\s*\]/g)) {
      const name = m[1] ?? m[2]
      if (!used.has(name)) used.set(name, f)
    }
  }
  assert.ok(used.size >= 30, `expected to find the variables, found ${used.size}`)
  const missing = [...used].filter(([name]) => !GENERIC_ENV.has(name) && !page.includes('`' + name + '`'))
  assert.deepEqual(missing.map(([n, f]) => `${n} (${f})`), [], 'add these to docs/reference/configuration.md')
})

test('configuration.md names every PRESS_ variable written anywhere in the core, scripts and profile', () => {
  const files = [
    ...walk(join(root, 'packages/core/src'), p => /\.(js|cjs)$/.test(p)),
    ...walk(join(root, 'scripts'), p => /\.mjs$/.test(p)),
    join(root, 'profiles/press/cordis.patch.yml'),
    join(root, '.env.example'),
  ]
  const page = read('docs/reference/configuration.md')
  const missing = new Set()
  for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/\bPRESS_[A-Z][A-Z0-9_]*\b/g)) if (!page.includes('`' + m[0] + '`')) missing.add(`${m[0]} (${f.slice(root.length + 1)})`)
  assert.deepEqual([...missing], [], 'add these to docs/reference/configuration.md')
})

test('configuration.md names every provider variable of config/providers.yaml', () => {
  const page = read('docs/reference/configuration.md')
  const text = read('config/providers.yaml')
  const names = new Set([...text.matchAll(/apiKeyEnv:\s*([A-Z][A-Z0-9_]+)/g)].map(m => m[1]))
  for (const m of text.matchAll(/\$\{([A-Z][A-Z0-9_]+)/g)) names.add(m[1])
  assert.ok(names.size >= 5)
  assert.deepEqual([...names].filter(n => !page.includes('`' + n + '`')), [])
})

test('configuration.md lists every key of the press-core host row, with its default', () => {
  const src = read('packages/core/src/index.js')
  const block = src.slice(src.indexOf('export const Config = z.object({'), src.indexOf('\n})', src.indexOf('export const Config')))
  const keys = [...block.matchAll(/^\s{2}(\w+): z\./gm)].map(m => m[1])
  assert.ok(keys.length >= 15)
  const page = read('docs/reference/configuration.md')
  assert.deepEqual(keys.filter(k => !page.includes('| `' + k + '` |')), [])
})

test('the reference index links every page of docs/reference', () => {
  const index = read('docs/reference/README.md')
  for (const f of readdirSync(join(root, 'docs/reference')).filter(f => f !== 'README.md')) assert.ok(index.includes(`(${f})`), `${f} is not linked from docs/reference/README.md`)
  assert.ok(existsSync(join(root, 'docs/reference/http-api.md')))
})
