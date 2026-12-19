import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readLicense, projectCapacityProblem, agentCapacityProblem, hasFeature, COMMUNITY, EDITIONS, GRACE_DAYS, VENDOR_KEYS, REVOKED_KIDS, REVOKED_LICENCES } from '../packages/core/src/edition.js'
import { startApp } from './helpers.mjs'
import { testKeyring, signTestLicence } from './helpers-licence.mjs'

const ring = testKeyring()
const keys = ring.keys
const signLicense = (claims, r = ring) => signTestLicence(claims, r)
const DAY = 86_400_000

test('no key is Community with its caps', () => {
  const e = readLicense('', { keys })
  assert.equal(e.edition, 'community')
  assert.equal(e.projects, COMMUNITY.projects)
  assert.equal(e.agents, COMMUNITY.agents)
  assert.equal(e.problem, null)
})

test('a signed key lifts the caps and adds features', () => {
  const key = signLicense({ sub: 'Example Ltd', projects: null, agents: 500, features: ['white_label', 'BAD FEATURE'] })
  const e = readLicense(key, { keys })
  assert.equal(e.edition, 'enterprise')
  assert.equal(e.licensee, 'Example Ltd')
  assert.equal(e.projects, null)
  assert.equal(e.agents, 500)
  assert.ok(hasFeature(e, 'sso'))
  assert.ok(hasFeature(e, 'white_label'))
  assert.ok(!e.features.includes('BAD FEATURE'))
})

test('a tampered, foreign or unverifiable key falls back to Community', () => {
  const key = signLicense({ edition: 'enterprise', projects: 50, agents: 50 })
  const [p, body, sig, pq] = key.split('.')
  const forged = Buffer.from(Buffer.from(body, 'base64url').toString().replace('50', '99')).toString('base64url')
  assert.equal(readLicense(`${p}.${forged}.${sig}.${pq}`, { keys }).edition, 'community')
  assert.match(readLicense(`${p}.${forged}.${sig}.${pq}`, { keys }).problem, /assinatura/)
  const other = testKeyring()
  assert.equal(readLicense(signLicense({ edition: 'enterprise' }, other), { keys }).edition, 'community')
  assert.match(readLicense(key, { keys: [] }).problem, /chave pública/)
  assert.match(readLicense('not-a-key', { keys }).problem, /formato/)
  assert.match(readLicense(signLicense({ edition: 'platinum' }), { keys }).problem, /edição/)
  assert.match(readLicense(signLicense({ edition: 'enterprise', projects: -1 }), { keys }).problem, /limites/)
})

test('an expired key works through the grace period, then stops', () => {
  const exp = new Date('2027-01-31T23:59:59Z')
  const key = signLicense({ projects: 10, agents: 10, exp: exp.toISOString() })
  assert.equal(readLicense(key, { keys, now: exp.getTime() - DAY }).grace, false)
  const late = readLicense(key, { keys, now: exp.getTime() + DAY })
  assert.equal(late.edition, 'enterprise')
  assert.equal(late.grace, true)
  const gone = readLicense(key, { keys, now: exp.getTime() + (GRACE_DAYS + 1) * DAY })
  assert.equal(gone.edition, 'community')
  assert.match(gone.problem, /vencida/)
})

test('capacity counts projects and agents across the installation', () => {
  const agents = n => Array.from({ length: n }, (_, i) => ({ slug: `a${i}`, name: `A${i}` }))
  const store = { listTenants: () => [{ id: 't1', draft: { agents: agents(4) } }, { id: 't2', draft: { agents: agents(4) } }] }
  const edition = { label: 'Community', projects: 3, agents: 10 }
  assert.equal(projectCapacityProblem(undefined, store, {}), null)
  assert.equal(projectCapacityProblem(edition, store, { agents: agents(2) }), null)
  assert.match(projectCapacityProblem(edition, store, { agents: agents(3) }), /10 agentes/)
  assert.match(projectCapacityProblem({ ...edition, projects: 2 }, store, {}), /2 projetos/)
  assert.equal(agentCapacityProblem(edition, store, 't1', { agents: agents(6) }), null)
  assert.match(agentCapacityProblem(edition, store, 't1', { agents: agents(7) }), /10 agentes/)
  // Above the cap (a licence ended): editing or removing agents still works.
  const over = { ...edition, agents: 5 }
  assert.equal(agentCapacityProblem(over, store, 't1', { agents: agents(4) }), null)
  assert.equal(agentCapacityProblem(over, store, 't1', { agents: agents(1) }), null)
  assert.ok(agentCapacityProblem(over, store, 't1', { agents: agents(5) }))
  assert.equal(agentCapacityProblem({ ...edition, agents: null }, store, 't1', { agents: agents(99) }), null)
})

test('HTTP: the edition caps new projects and agents with 402, and /meta reports usage', async () => {
  const app = await startApp()
  try {
    app.registry.edition = readLicense('', { keys })
    const meta = await app.api('GET', '/meta')
    assert.equal(meta.data.edition.edition, 'community')
    const start = meta.data.edition.usage.projects
    for (let i = start; i < COMMUNITY.projects; i++) {
      const r = await app.api('POST', '/tenants', { body: { name: `P${i}`, slug: `p-${i}` } })
      assert.equal(r.status, 200, JSON.stringify(r.data))
    }
    const full = await app.api('POST', '/tenants', { body: { name: 'One too many', slug: 'one-too-many' } })
    assert.equal(full.status, 402)
    assert.match(full.data.error, /projetos/)

    const t = app.store.listTenants()[0]
    const many = Array.from({ length: COMMUNITY.agents + 1 }, (_, i) => ({ slug: `ag${i}`, name: `Ag${i}` }))
    const save = await app.api('PUT', `/tenants/${t.id}/draft`, { body: { spec: { ...t.draft, agents: many } } })
    assert.equal(save.status, 402)
    assert.match(save.data.error, /agentes/)

    const lic = await app.api('GET', '/global/license')
    assert.equal(lic.data.limits.projects, COMMUNITY.projects)
    assert.equal(lic.data.usage.projects, COMMUNITY.projects)
    // A key signed with any private key but the vendor's is refused, not stored.
    const put = await app.api('PUT', '/global/license', { body: { key: signLicense({ edition: 'enterprise' }) } })
    assert.equal(put.status, 422)
  } finally {
    await app.close()
  }
})

test('HTTP: a section branch cannot grow agents past the cap', async () => {
  const app = await startApp()
  try {
    app.registry.edition = { ...readLicense('', { keys }), agents: 2 }
    const base = { name: 'Acme', agents: [{ slug: 'a', name: 'A' }] }
    const { data: imp } = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'cap-branch', spec: base }) } })
    const opened = (await app.api('POST', `/tenants/${imp.id}/branches`, { body: { section: 'agents' } })).data
    const draft = structuredClone(opened.draft)
    draft.agents = [{ slug: 'a', name: 'A' }, { slug: 'b', name: 'B' }, { slug: 'c', name: 'C' }]
    const r = await app.api('PUT', `/tenants/${imp.id}/branches/${opened.sections.agents.branch.id}`, { body: { spec: draft, baseRevision: opened.sections.agents.branch.revision } })
    assert.equal(r.status, 402)
    assert.equal(app.store.getTenant(imp.id).draft.agents.length, 1)
    draft.agents = draft.agents.slice(0, 2)
    const ok = await app.api('PUT', `/tenants/${imp.id}/branches/${opened.sections.agents.branch.id}`, { body: { spec: draft, baseRevision: opened.sections.agents.branch.revision } })
    assert.equal(ok.status, 200)
  } finally {
    await app.close()
  }
})

test('there are two editions: Community and Enterprise', () => {
  assert.deepEqual(Object.keys(EDITIONS), ['community', 'enterprise'])
  const e = readLicense(signLicense({ edition: 'pro', projects: 10, agents: 10 }), { keys })
  assert.equal(e.edition, 'community')
  assert.match(e.problem, /edição/)
})

test('a signed key with a non-string expiry is refused, not thrown', () => {
  const e = readLicense(signLicense({ edition: 'enterprise', exp: 1 }), { keys })
  assert.equal(e.edition, 'community')
  assert.match(e.problem, /validade/)
})

test('a plugin may name a licence feature and a sign-in method; bad ones fail at load', async () => {
  const { definePressPlugin } = await import('../packages/core/src/sdk.js')
  const base = { id: 'x_test', name: 'X', description: 'x', version: '1.0.0' }
  const signIn = { label: 'SSO', ready: () => true, authorizeUrl: async () => 'https://idp.example.com', identify: async () => ({ email: 'a@example.com' }) }
  assert.equal(definePressPlugin({ ...base, feature: 'sso', signIn }).pressPlugin.feature, 'sso')
  assert.throws(() => definePressPlugin({ ...base, feature: 'SSO!' }), /feature/)
  assert.throws(() => definePressPlugin({ ...base, signIn: { ...signIn, label: '' } }), /signIn.label/)
  assert.throws(() => definePressPlugin({ ...base, signIn: { ...signIn, identify: 'no' } }), /signIn.identify/)
})

test('the shipped keyring holds vk-2026a with its recorded fingerprint', async () => {
  const { createPublicKey, createHash } = await import('node:crypto')
  const entry = VENDOR_KEYS.find(k => k.kid === 'vk-2026a')
  assert.ok(entry, 'vk-2026a is in VENDOR_KEYS')
  assert.ok(Object.isFrozen(entry))
  // Decoded from the PEM body, not through createPublicKey: Node before 24.7 cannot parse ML-DSA keys.
  const der = pem => Buffer.from(pem.replace(/-----[A-Z ]+-----|\s/g, ''), 'base64')
  assert.equal(createPublicKey(entry.ed25519).asymmetricKeyType, 'ed25519')
  assert.equal(createHash('sha256').update(der(entry.ed25519)).update(der(entry.mldsa65)).digest('hex'),
    '04b15294053b4ee1fa4e2970ab8b05b9a8c605be2ecdec512e54c9b231451a7f')
  assert.equal(new Set(VENDOR_KEYS.map(k => k.kid)).size, VENDOR_KEYS.length, 'kids are unique')
})

test('the shipped keyring is frozen, and a key signed by any other ring is refused', () => {
  for (const list of [VENDOR_KEYS, REVOKED_KIDS, REVOKED_LICENCES]) { assert.ok(Array.isArray(list)); assert.ok(Object.isFrozen(list)) }
  const e = readLicense(signLicense({ edition: 'enterprise', projects: null, agents: null }))
  assert.equal(e.edition, 'community')
  assert.match(e.problem, /chave desconhecida/)
  const forged = readLicense(signTestLicence({ edition: 'enterprise', projects: null, agents: null }, testKeyring('vk-2026a')))
  assert.equal(forged.edition, 'community')
  assert.match(forged.problem, /assinatura/)
})
