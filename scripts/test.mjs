#!/usr/bin/env node
// `pnpm test`: the whole suite against Postgres.
//
// Tests get their own database (default `press_test` on the docker-compose
// server), never the one `pnpm dev` uses: some of them drop and recreate tables.
// It is created on first run. TEST_DATABASE_URL points elsewhere (CI does).
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isBun } from './runtime.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const url = process.env.TEST_DATABASE_URL || 'postgresql://press:press@localhost:5432/press_test'
// pg is a dependency of agentpress-platform, not of the workspace root.
const pg = createRequire(join(root, 'packages/core/package.json'))('pg')

const target = new URL(url)
const name = decodeURIComponent(target.pathname.slice(1))
const admin = new URL(url)
admin.pathname = '/postgres'
const client = new pg.Client({ connectionString: admin.toString() })
try {
  await client.connect()
} catch (e) {
  console.error(`Postgres is not reachable at ${admin.host} (${e.message}).\n  docker compose up -d postgres`)
  process.exit(1)
}
if (!(await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount) {
  await client.query(`CREATE DATABASE "${name.replace(/"/g, '""')}"`)
  console.log(`created test database ${name}`)
}
await client.end()
// Once, here: test files run in parallel, and concurrent CREATE EXTENSION on a fresh database races.
const db = new pg.Client({ connectionString: url })
await db.connect()
await db.query('CREATE EXTENSION IF NOT EXISTS vector')
await db.end()

const files = readdirSync(join(root, 'test')).filter(f => f.endsWith('.test.mjs')).map(f => join('test', f))
// Bun maps node:test onto `bun test`; Node keeps its own runner.
// bun test stops a test after 5 s by default; the CLI tests generate whole projects.
const r = spawnSync(process.execPath, [...(isBun ? ['test', '--timeout', '120000'] : ['--test']), ...process.argv.slice(2), ...files], {
  cwd: root, stdio: 'inherit',
  // The built-in embedding model is not downloaded by the suite (lexical unless a test injects an embedder).
  env: { EMBED_PROVIDER: 'off', ...process.env, TEST_DATABASE_URL: url, PRESS_TEST_DATABASE_URL: process.env.PRESS_TEST_DATABASE_URL || url },
})
process.exit(r.status ?? 1)
