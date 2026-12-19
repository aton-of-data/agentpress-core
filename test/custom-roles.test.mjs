// Custom roles (Enterprise feature custom_roles): validation, routes, and what `can` gives through real routes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { customRolesProblems, can, setRoleSource, PERMISSIONS } from '../packages/core/src/policy.js'
import { readLicense } from '../packages/core/src/edition.js'
import { startApp } from './helpers.mjs'

const enterprise = { ...readLicense(''), edition: 'enterprise', features: ['custom_roles'] }
const role = (over = {}) => ({ id: 'reader_plus', label: 'Leitor+', scope: 'tenant', grants: ['tenant.read', 'leads.read'], ...over })

test('validation: ids, labels, scopes and grants', () => {
  assert.deepEqual(customRolesProblems([role()]), [])
  assert.deepEqual(customRolesProblems([role({ scope: 'global', grants: ['users.global.manage', 'inbox.*'] })]), [])
  assert.ok(customRolesProblems('x').length)
  assert.ok(customRolesProblems(Array.from({ length: 51 }, (_, i) => role({ id: `r_${i}` }))).length)
  for (const id of ['Bad', '1abc', 'a', 'x'.repeat(41), 'has-dash', 5, undefined]) assert.ok(customRolesProblems([role({ id })]).length, String(id))
  for (const id of ['owner', 'viewer', 'platform_admin', 'auditor']) assert.match(customRolesProblems([role({ id })]).join(), /reservado/)
  assert.match(customRolesProblems([role(), role()]).join(), /repetido/)
  assert.ok(customRolesProblems([role({ label: '' })]).length)
  assert.ok(customRolesProblems([role({ label: 'x'.repeat(61) })]).length)
  assert.ok(customRolesProblems([role({ scope: 'other' })]).length)
  assert.ok(customRolesProblems([role({ grants: [] })]).length)
  assert.ok(customRolesProblems([role({ grants: ['*'] })]).length)
  assert.ok(customRolesProblems([role({ grants: ['nope.read'] })]).length)
  assert.ok(customRolesProblems([role({ grants: ['nope.*'] })]).length)
  assert.ok(customRolesProblems([role({ grants: [3] })]).length)
  for (const g of ['tenant.create', 'tenant.delete', 'policy.global.edit', 'plugins.global.edit', 'users.global.manage', 'tenant.*']) {
    assert.ok(customRolesProblems([role({ grants: [g] })]).length, `tenant scope must refuse ${g}`)
  }
  assert.ok(PERMISSIONS.includes('tenant.create'))
})

test('can() resolves built-in roles first, then the custom list', () => {
  setRoleSource(() => [role(), { id: 'viewer', label: 'Falso', scope: 'tenant', grants: ['*'] }])
  try {
    assert.equal(can({ memberships: { t1: 'reader_plus' } }, 'leads.read', 't1'), true)
    assert.equal(can({ memberships: { t1: 'reader_plus' } }, 'leads.write', 't1'), false)
    assert.equal(can({ globalRole: 'reader_plus', memberships: {} }, 'leads.read', 't1'), false, 'a tenant role is no global role')
    assert.equal(can({ memberships: { t1: 'viewer' } }, 'leads.write', 't1'), false, 'built-in wins over a custom entry with the same id')
  } finally { setRoleSource(null) }
})

test('PUT /global/roles needs the feature (402); GET still works and says editable: false', async t => {
  const app = await startApp()
  t.after(app.close)
  app.registry.edition = readLicense('')
  const put = await app.api('PUT', '/global/roles', { body: { custom: [role()] } })
  assert.equal(put.status, 402)
  const get = await app.api('GET', '/global/roles')
  assert.equal(get.status, 200)
  assert.equal(get.data.editable, false)
  assert.deepEqual(get.data.custom, [])
  assert.ok(get.data.builtin.global.some(r => r.id === 'platform_admin'))
  assert.ok(get.data.builtin.tenant.some(r => r.id === 'owner' && r.grants.length))
  assert.deepEqual(get.data.permissions, PERMISSIONS)
})

test('PUT/GET round trip, validation errors, /meta lists custom roles', async t => {
  const app = await startApp()
  t.after(app.close)
  app.registry.edition = enterprise
  const bad = await app.api('PUT', '/global/roles', { body: { custom: [role({ grants: ['*'] })] } })
  assert.equal(bad.status, 400)
  assert.match(bad.data.error, /\*/)
  const put = await app.api('PUT', '/global/roles', { body: { custom: [role(), role({ id: 'ops', label: 'Operação', scope: 'global', grants: ['audit.read'] })] } })
  assert.equal(put.status, 200, JSON.stringify(put.data))
  assert.equal(put.data.editable, true)
  assert.equal(put.data.custom.length, 2)
  const get = await app.api('GET', '/global/roles')
  assert.deepEqual(get.data.custom, put.data.custom)
  const meta = await app.api('GET', '/meta')
  assert.equal(meta.data.tenantRoles.reader_plus.label, 'Leitor+')
  assert.equal(meta.data.globalRoles.ops, 'Operação')
  await app.store.auditQueue
  const audit = await app.store.listAudit(null)
  assert.ok(audit.some(a => a.action === 'roles.update'))
  const noRights = await app.store.upsertUser({ email: 'v@example.test', name: 'V' })
  await app.store.setMembership(noRights, (await app.api('POST', '/tenants', { body: { name: 'X', slug: 'x-roles' } })).data.id, 'viewer')
  const tok = await app.store.issueToken(noRights, 't')
  assert.equal((await app.api('PUT', '/global/roles', { token: tok, body: { custom: [] } })).status, 403)
  assert.equal((await app.api('GET', '/global/roles', { token: tok })).status, 403, 'a viewer manages no users')
})

test('a custom tenant role gives exactly its grants through real routes', async t => {
  const app = await startApp()
  t.after(app.close)
  app.registry.edition = enterprise
  assert.equal((await app.api('PUT', '/global/roles', { body: { custom: [role()] } })).status, 200)
  const tenant = (await app.api('POST', '/tenants', { body: { name: 'Roles', slug: 'roles-t' } })).data
  const bogus = await app.api('POST', `/tenants/${tenant.id}/members`, { body: { email: 'a@example.test', role: 'ghost_role' } })
  assert.equal(bogus.status, 400)
  const added = await app.api('POST', `/tenants/${tenant.id}/members`, { body: { email: 'a@example.test', role: 'reader_plus', issueToken: true } })
  assert.equal(added.status, 200, JSON.stringify(added.data))
  const tok = added.data.token
  assert.ok(tok)
  assert.equal((await app.api('GET', `/tenants/${tenant.id}/leads`, { token: tok })).status, 200)
  assert.equal((await app.api('GET', `/tenants/${tenant.id}/runs`, { token: tok })).status, 403)
  assert.equal((await app.api('GET', `/tenants/${tenant.id}/audit`, { token: tok })).status, 403)
  // A tenant-scope role is not accepted as a global role, and the reverse.
  assert.equal((await app.api('POST', '/global/users', { body: { email: 'g@example.test', globalRole: 'reader_plus' } })).status, 400)
})

test('a custom global role is accepted for a user and grants its permissions', async t => {
  const app = await startApp()
  t.after(app.close)
  app.registry.edition = enterprise
  await app.api('PUT', '/global/roles', { body: { custom: [{ id: 'ops', label: 'Operação', scope: 'global', grants: ['audit.read', 'tenant.read'] }] } })
  const r = await app.api('POST', '/global/users', { body: { email: 'ops@example.test', globalRole: 'ops', issueToken: true } })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  const tenant = (await app.api('POST', '/tenants', { body: { name: 'G', slug: 'g-roles' } })).data
  assert.equal((await app.api('GET', `/tenants/${tenant.id}/audit`, { token: r.data.token })).status, 200)
  assert.equal((await app.api('GET', `/tenants/${tenant.id}/runs`, { token: r.data.token })).status, 403)
  assert.equal((await app.api('GET', '/me', { token: r.data.token })).data.globalRoleLabel, 'Operação')
})

test('409 when removing or re-scoping a role in use; unused roles can go', async t => {
  const app = await startApp()
  t.after(app.close)
  app.registry.edition = enterprise
  await app.api('PUT', '/global/roles', { body: { custom: [role(), role({ id: 'spare', label: 'Sobra' })] } })
  const tenant = (await app.api('POST', '/tenants', { body: { name: 'U', slug: 'u-roles' } })).data
  await app.api('POST', `/tenants/${tenant.id}/members`, { body: { email: 'inuse@example.test', role: 'reader_plus' } })
  const gone = await app.api('PUT', '/global/roles', { body: { custom: [role({ id: 'spare', label: 'Sobra' })] } })
  assert.equal(gone.status, 409)
  assert.match(gone.data.error, /inuse@example\.test/)
  const moved = await app.api('PUT', '/global/roles', { body: { custom: [role({ scope: 'global' }), role({ id: 'spare', label: 'Sobra' })] } })
  assert.equal(moved.status, 409)
  const ok = await app.api('PUT', '/global/roles', { body: { custom: [role()] } })
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.data.custom.map(r => r.id), ['reader_plus'])
})

test('after the licence ends, existing custom roles keep working; only PUT is refused', async t => {
  const app = await startApp()
  t.after(app.close)
  app.registry.edition = enterprise
  await app.api('PUT', '/global/roles', { body: { custom: [role()] } })
  const tenant = (await app.api('POST', '/tenants', { body: { name: 'L', slug: 'l-roles' } })).data
  const added = await app.api('POST', `/tenants/${tenant.id}/members`, { body: { email: 'l@example.test', role: 'reader_plus', issueToken: true } })
  app.registry.edition = readLicense('')
  assert.equal((await app.api('GET', `/tenants/${tenant.id}/leads`, { token: added.data.token })).status, 200)
  assert.equal((await app.api('GET', `/tenants/${tenant.id}/runs`, { token: added.data.token })).status, 403)
  const get = await app.api('GET', '/global/roles')
  assert.equal(get.data.custom.length, 1)
  assert.equal(get.data.editable, false)
  assert.equal((await app.api('PUT', '/global/roles', { body: { custom: [] } })).status, 402)
})

test('a role that manages users cannot hand out more than it holds', async t => {
  const app = await startApp()
  t.after(app.close)
  app.registry.edition = enterprise
  await app.api('PUT', '/global/roles', { body: { custom: [
    { id: 'hr', label: 'RH', scope: 'global', grants: ['users.global.manage', 'tenant.read'] },
    { id: 'desk', label: 'Balcão', scope: 'tenant', grants: ['tenant.read', 'users.tenant.manage'] },
  ] } })
  const hr = (await app.api('POST', '/global/users', { body: { email: 'hr@example.test', globalRole: 'hr', issueToken: true } })).data.token
  const up = await app.api('POST', '/global/users', { token: hr, body: { email: 'hr@example.test', globalRole: 'platform_admin' } })
  assert.equal(up.status, 403)
  assert.equal((await app.api('POST', '/global/users', { token: hr, body: { email: 'peer@example.test', globalRole: 'hr' } })).status, 200)
  const tenant = (await app.api('POST', '/tenants', { body: { name: 'E', slug: 'e-roles' } })).data
  const added = await app.api('POST', `/tenants/${tenant.id}/members`, { body: { email: 'desk@example.test', role: 'desk', issueToken: true } })
  assert.equal(added.status, 200, JSON.stringify(added.data))
  const desk = added.data.token
  assert.ok(desk)
  assert.equal((await app.api('POST', `/tenants/${tenant.id}/members`, { token: desk, body: { email: 'x@example.test', role: 'editor' } })).status, 403)
  assert.equal((await app.api('POST', `/tenants/${tenant.id}/members`, { token: desk, body: { email: 'y@example.test', role: 'viewer' } })).status, 403)
  assert.equal((await app.api('POST', `/tenants/${tenant.id}/members`, { token: desk, body: { email: 'z@example.test', role: 'desk' } })).status, 200)
})
