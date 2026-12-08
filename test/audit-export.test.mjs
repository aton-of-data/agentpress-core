import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readLicense } from '../packages/core/src/edition.js'
import { startApp } from './helpers.mjs'

const ENTERPRISE = { ...readLicense(''), edition: 'enterprise', label: 'Enterprise', features: ['audit_export'] }

async function raw(app, path, token = app.adminToken) {
  const res = await fetch(`${app.base}/press/api${path}`, { headers: { authorization: `Bearer ${token}` } })
  return { status: res.status, headers: res.headers, text: await res.text() }
}

/** Minimal RFC 4180 reader, enough to check the quoting round-trips. */
function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++ }
    else cell += c
  }
  return rows
}

async function seed(app) {
  const a = (await app.api('POST', '/tenants', { body: { name: 'Alpha', slug: 'alpha-co' } })).data
  const b = (await app.api('POST', '/tenants', { body: { name: 'Beta', slug: 'beta-co' } })).data
  await app.store.audit('user:x@example.test', 'test.alpha', { tenantId: a.id, detail: { note: '=HYPERLINK("http://example.test")', text: 'a,b "c"\nd' } })
  await app.store.audit('=cmd|x', 'test.beta', { tenantId: b.id, detail: { n: 1 } })
  await app.store.auditQueue
  return { a, b }
}

test('audit export: 402 on Community, 403 without audit.read', async t => {
  const app = await startApp()
  t.after(app.close)
  const { a } = await seed(app)
  app.registry.edition = readLicense('')
  assert.equal((await raw(app, '/global/audit/export')).status, 402)
  assert.equal((await raw(app, `/tenants/${a.id}/audit/export`)).status, 402)

  app.registry.edition = ENTERPRISE
  await app.api('POST', `/tenants/${a.id}/members`, { body: { email: 'ed@example.test', role: 'editor', issueToken: true } })
  const token = (await app.api('POST', `/tenants/${a.id}/members`, { body: { email: 'ed2@example.test', role: 'editor', issueToken: true } })).data.token
  assert.ok(token)
  assert.equal((await raw(app, `/tenants/${a.id}/audit/export`, token)).status, 403)
  assert.equal((await raw(app, '/global/audit/export', token)).status, 403)
  assert.equal((await raw(app, '/global/audit/export?format=xml')).status, 400)
  assert.equal((await raw(app, '/global/audit/export?from=yesterday')).status, 400)
})

test('audit export: JSONL and CSV downloads, formula neutralization, chain header', async t => {
  const app = await startApp()
  t.after(app.close)
  await seed(app)
  app.registry.edition = ENTERPRISE

  const j = await raw(app, '/global/audit/export')
  assert.equal(j.status, 200)
  assert.equal(j.headers.get('content-type'), 'application/x-ndjson')
  assert.match(j.headers.get('content-disposition'), /^attachment; filename="audit-global-\d{4}-\d{2}-\d{2}\.jsonl"$/)
  assert.equal(j.headers.get('cache-control'), 'no-store')
  assert.equal(j.headers.get('x-audit-chain'), 'ok')
  const lines = j.text.trim().split('\n').map(l => JSON.parse(l))
  assert.ok(lines.length >= 2)
  assert.deepEqual(Object.keys(lines[0]), ['seq', 'at', 'actor', 'tenant_id', 'action', 'detail', 'prev_hash', 'hash'])
  assert.equal(typeof lines[0].detail, 'object')
  assert.ok(lines.every((l, i) => i === 0 || Number(l.seq) > Number(lines[i - 1].seq)), 'oldest first')

  const c = await raw(app, '/global/audit/export?format=csv')
  assert.equal(c.headers.get('content-type'), 'text/csv; charset=utf-8')
  assert.match(c.headers.get('content-disposition'), /\.csv"$/)
  const rows = parseCsv(c.text)
  assert.equal(rows[0].join(','), 'seq,at,actor,tenant_id,action,detail,prev_hash,hash')
  assert.ok(rows.slice(1).every(r => r.length === 8))
  const beta = rows.find(r => r[4] === 'test.beta')
  assert.equal(beta[2], "'=cmd|x", 'a leading = is neutralized')
  const alpha = rows.find(r => r[4] === 'test.alpha')
  const detail = JSON.parse(alpha[5])
  assert.equal(detail.text, 'a,b "c"\nd', 'commas, quotes and newlines survive quoting')
  for (const r of rows.slice(1)) for (const cell of r) assert.ok(!/^[=+\-@\t\r]/.test(cell), `unneutralized cell: ${cell}`)

  const log = (await app.store.listAudit(null)).find(r => r.action === 'audit.export')
  assert.ok(['csv', 'jsonl'].includes(log.detail.format))
  assert.equal(typeof log.detail.rows, 'number')
})

test('audit export: date filter, and a tenant export holds only that tenant', async t => {
  const app = await startApp()
  t.after(app.close)
  const { a, b } = await seed(app)
  app.registry.edition = ENTERPRISE

  const mine = await raw(app, `/tenants/${a.id}/audit/export`)
  assert.equal(mine.status, 200)
  assert.match(mine.headers.get('content-disposition'), /audit-alpha-co-/)
  const rowsA = mine.text.trim().split('\n').map(l => JSON.parse(l))
  assert.ok(rowsA.length >= 1)
  assert.ok(rowsA.every(r => r.tenant_id === a.id))
  assert.ok(!rowsA.some(r => r.action === 'test.beta'))
  assert.ok((await raw(app, `/tenants/${b.id}/audit/export`)).text.includes('test.beta'))

  const future = await raw(app, '/global/audit/export?from=2999-01-01')
  assert.equal(future.status, 200)
  assert.equal(future.text, '')
  const past = await raw(app, '/global/audit/export?to=2000-01-01')
  assert.equal(past.text, '')
  const today = new Date().toISOString().slice(0, 10)
  const day = await raw(app, `/global/audit/export?from=${today}&to=${today}`)
  assert.ok(day.text.includes('test.alpha'))
})
