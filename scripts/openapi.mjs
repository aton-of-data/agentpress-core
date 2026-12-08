#!/usr/bin/env node
// Lists the HTTP routes of the admin and public APIs, read from the route tables
// in packages/core/src/http.js. test/openapi.test.mjs compares this list with
// docs/reference/openapi.yaml, so the reference cannot drift from the code.
//
//   node scripts/openapi.mjs          one `METHOD /path` per line
//   node scripts/openapi.mjs --json   the same as JSON
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const HTTP = join(root, 'packages/core/src/http.js')

/** The two prefixes the route tables are mounted on (see `handle(api, ...)` and `handle(pub, ...)`). */
export const PREFIXES = { api: '/press/api', pub: '/press/v1' }

/**
 * Routes of the admin table (`const api = router([`) and the public table (`const pub = router([`).
 * A route is written `['METHOD', '/path', handler]`; `:id` segments become `{id}`.
 * @param {string} [source] text of http.js
 * @returns {{ method: string, path: string, table: 'api'|'pub', openapi: string }[]}
 */
export function extractRoutes(source = readFileSync(HTTP, 'utf8')) {
  const at = source.indexOf('const pub = router([')
  const start = source.indexOf('const api = router([')
  if (start < 0 || at < 0 || at < start) throw new Error('http.js: route tables `api` and `pub` not found')
  const out = []
  for (const [table, text] of [['api', source.slice(start, at)], ['pub', source.slice(at)]]) {
    const end = table === 'pub' ? text.indexOf('\n  ])') : text.length
    const body = text.slice(0, end < 0 ? text.length : end)
    for (const m of body.matchAll(/\[\s*'(GET|POST|PUT|PATCH|DELETE)',\s*'(\/[^']*)'/g)) {
      out.push({ method: m[1], path: m[2], table, openapi: PREFIXES[table] + m[2].replace(/:([A-Za-z]+)/g, '{$1}') })
    }
  }
  return out
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const routes = extractRoutes()
  if (process.argv.includes('--json')) console.log(JSON.stringify(routes, null, 2))
  else for (const r of routes) console.log(`${r.method} ${r.openapi}`)
}
