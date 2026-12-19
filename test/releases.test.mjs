// Releases: review gate, progressive delivery (alpha / beta / stable) served by the
// real runtime on Postgres, the exposure rule, diffs, and the migration of old databases.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { applySection, assignRelease, bucketOf, describeDiff, lineDiff, rolloutProblems, sectionChanges, specDiff, widenedVersions } from '../packages/core/src/releases.js'
import { effectivePolicy, validateLocalPolicy, can } from '../packages/core/src/policy.js'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import { TurnRuntime } from '../packages/core/src/runtime.js'
import greeting from '../plugins/greeting/index.js'
import { fakeCtx, startApp, testStore, TEST_DATABASE_URL } from './helpers.mjs'

const spec = welcome => ({ name: 'Acme', agents: [{ slug: 'a', name: 'A' }], theme: { welcome } })

// ── pure logic ──────────────────────────────────────────────────────────────

test('buckets are stable per customer and spread evenly', () => {
  assert.equal(bucketOf('t1', 'web:abc'), bucketOf('t1', 'web:abc'))
  const counts = new Array(10).fill(0)
  for (let i = 0; i < 5000; i++) counts[Math.floor(bucketOf('t1', `web:v${i}`) / 10)]++
  for (const c of counts) assert.ok(c > 400 && c < 600, `decile size ${c}`)
})

test('assignment: tracks take their share, raising a percentage only adds people', () => {
  const t = (alpha, beta) => ({ id: 't1', published: { v: 1 }, publishedVersion: 1, rollout: { alpha: { version: 3, percent: alpha, spec: { v: 3 } }, beta: { version: 2, percent: beta, spec: { v: 2 } } } })
  const people = Array.from({ length: 4000 }, (_, i) => `whatsapp:55${i}`)
  const at = (a, b) => people.map(p => assignRelease(t(a, b), p).version)
  const small = at(10, 20)
  const share = v => small.filter(x => x === v).length / people.length
  assert.ok(Math.abs(share(3) - 0.10) < 0.03 && Math.abs(share(2) - 0.20) < 0.03 && Math.abs(share(1) - 0.70) < 0.03)
  const wider = at(40, 20)
  people.forEach((_, i) => { if (small[i] === 3) assert.equal(wider[i], 3, 'an alpha customer stays in alpha when it grows') })
  people.forEach((_, i) => { if (small[i] === 2) assert.equal(wider[i], 2, 'growing alpha never moves beta customers') })
  assert.deepEqual(assignRelease({ id: 't1', published: { v: 1 }, publishedVersion: 1 }, 'web:x'), { spec: { v: 1 }, version: 1, track: 'stable' })
})

test('exposure rule: only more audience for a never-stable version widens', () => {
  const wasStable = v => v <= 2
  const cur = { stable: 2, alpha: { version: 3, percent: 10 }, beta: null }
  assert.deepEqual(widenedVersions(cur, { ...cur, alpha: { version: 3, percent: 30 } }, wasStable), [3])
  assert.deepEqual(widenedVersions(cur, { ...cur, alpha: null }, wasStable), [], 'halting a canary narrows')
  assert.deepEqual(widenedVersions(cur, { ...cur, alpha: { version: 3, percent: 5 } }, wasStable), [])
  assert.deepEqual(widenedVersions(cur, { stable: 1, alpha: cur.alpha, beta: null }, wasStable), [], 'rollback to a former stable narrows')
  assert.deepEqual(widenedVersions(cur, { stable: 3, alpha: null, beta: null }, wasStable), [3], 'promotion widens')
  const status = { 1: 'approved', 2: 'approved', 3: 'approved', 4: 'pending' }
  const versionOf = v => (status[v] ? { status: status[v] } : undefined)
  assert.deepEqual(rolloutProblems({ stable: 2, alpha: { version: 3, percent: 60 }, beta: { version: 1, percent: 50 } }, versionOf), ['alfa + beta passam de 100%'])
  assert.match(rolloutProblems({ stable: 2, alpha: { version: 4, percent: 5 } }, versionOf)[0], /não está aprovada/)
  assert.match(rolloutProblems({ stable: 2, alpha: { version: 3, percent: 5 }, beta: { version: 3, percent: 5 } }, versionOf)[0], /outro trilho/)
})

test('a construct part replaces only its own keys', () => {
  const base = { name: 'Acme', agents: [{ slug: 'a', instructions: 'i1' }], theme: { welcome: 'V1' }, rules: ['r'] }
  const over = { agents: [{ slug: 'a', instructions: 'i2' }], theme: { welcome: 'V2' } }
  const agents = applySection(base, over, 'agents')
  assert.equal(agents.agents[0].instructions, 'i2')
  assert.equal(agents.theme.welcome, 'V1')
  assert.deepEqual(agents.rules, ['r'])
  assert.equal(applySection(base, {}, 'rules').rules, undefined)
  assert.equal(sectionChanges(base, agents, 'theme').length, 0)
  assert.equal(sectionChanges(base, agents, 'agents').length, 1)
})

test('diff: agents by slug, list items, line diff of long text, and a summary draft', () => {
  const before = { name: 'Acme', persona: 'linha 1\nlinha 2\nlinha 3', rules: ['a', 'b'], agents: [{ slug: 'vendas', name: 'V', instructions: 'x' }, { slug: 'suporte', name: 'S' }] }
  const after = { name: 'Acme', persona: 'linha 1\nlinha 2 nova\nlinha 3', rules: ['b', 'c'], agents: [{ slug: 'vendas', name: 'V', instructions: 'y', tools: ['knowledge_search'] }, { slug: 'financeiro', name: 'F' }] }
  const d = specDiff(before, after)
  const at = p => d.find(c => c.path === p)
  assert.deepEqual(at('rules').added, ['c'])
  assert.deepEqual(at('rules').removed, ['a'])
  assert.equal(at('agents[vendas].instructions').kind, 'changed')
  assert.equal(at('agents[vendas].tools').kind, 'added')
  assert.equal(at('agents[suporte]').kind, 'removed')
  assert.equal(at('agents[financeiro]').kind, 'added')
  assert.deepEqual(at('persona').lines.filter(l => l.op !== ' ').map(l => l.op + l.text), ['-linha 2', '+linha 2 nova'])
  const summary = describeDiff(d)
  assert.match(summary, /Agente vendas: instruções, ferramentas/)
  assert.match(summary, /Agente financeiro: novo/)
  assert.match(summary, /Regras do cliente: \+1 −1/)
  assert.deepEqual(specDiff(before, structuredClone(before)), [])
  assert.equal(lineDiff('a'.repeat(10), 'b').length, 2)
})

test('policy: review and self-approval follow "local can only narrow"', () => {
  assert.equal(effectivePolicy({}, {}).requireReleaseReview, false)
  assert.equal(effectivePolicy({}, { requireReleaseReview: true }).requireReleaseReview, true)
  assert.equal(effectivePolicy({ requireReleaseReview: true }, { requireReleaseReview: false }).requireReleaseReview, true)
  assert.equal(effectivePolicy({}, {}).allowSelfApproval, false, 'four eyes by default')
  assert.equal(effectivePolicy({}, { allowSelfApproval: true }).allowSelfApproval, true)
  assert.equal(effectivePolicy({ allowSelfApproval: false }, { allowSelfApproval: true }).allowSelfApproval, false)
  assert.equal(effectivePolicy({}, {}).releaseTrack, 'stable')
  assert.equal(effectivePolicy({}, { releaseTrack: 'alpha', releasePercent: 10 }).releasePercent, 10)
  assert.equal(effectivePolicy({ releaseTrack: 'alpha', releasePercent: 10 }, { releaseTrack: 'stable' }).releaseTrack, 'alpha', 'a client cannot widen the network cap')
  assert.match(validateLocalPolicy({ releaseTrack: 'alpha', releasePercent: 10 }, { releaseTrack: 'stable', releasePercent: 100 })[0], /teto da rede/)
  assert.deepEqual(validateLocalPolicy({ requireReleaseReview: true }, { requireReleaseReview: false }), ['a rede exige revisão de versões'])
  assert.equal(can({ memberships: { t: 'owner' } }, 'tenant.release.approve', 't'), true)
  assert.equal(can({ memberships: { t: 'editor' } }, 'tenant.release.approve', 't'), false)
  assert.equal(can({ globalRole: 'agency_manager', memberships: {} }, 'tenant.release.approve', 't'), true)
})

// ── the real runtime serving several versions at once ───────────────────────

test('runtime on Postgres serves stable, beta and alpha to different customers at the same time', async t => {
  const { store, close } = await testStore()
  t.after(close)
  const ctx = fakeCtx()
  const registry = new PluginRegistry(ctx, store, { binding: () => undefined })
  registry.registerPlugin(greeting.pressPlugin, { source: 'test' })
  const rt = new TurnRuntime(ctx, store, registry, { llmMode: 'offline', idleMs: 1000, historyTurns: 2 })

  const tenant = await store.createTenant({ slug: 'waves', name: 'Acme', spec: spec('V1') })
  await store.setTenantPlugin(tenant.id, 'greeting', { enabled: true, settings: {} })
  await store.publish(tenant.id, { by: 'test' })
  for (const w of ['V2', 'V3']) {
    await store.updateDraft(tenant.id, spec(w))
    await store.submitRelease(tenant.id, { track: 'alpha', percent: 10, by: 'test', status: 'approved' })
  }
  await store.setRollout(tenant.id, { stable: 1, beta: { version: 2, percent: 30 }, alpha: { version: 3, percent: 20 } })

  const customers = [...Array.from({ length: 150 }, (_, i) => ['web', `visitor-${i}-${randomBytes(4).toString('hex')}`]), ...Array.from({ length: 50 }, (_, i) => ['whatsapp', `5511999${String(i).padStart(4, '0')}`])]
  const served = new Map()
  for (const [channel, id] of customers) {
    const out = await rt.runTurn({ tenant: store.getTenant(tenant.id), channel, externalId: id, text: 'oi' })
    const expected = assignRelease(store.getTenant(tenant.id), `${channel}:${id}`)
    assert.equal(out.reply, `V${expected.version}`, `${channel}:${id} answered by its own version`)
    served.set(`${channel}:${id}`, expected.version)
  }
  const count = v => [...served.values()].filter(x => x === v).length
  assert.ok(count(1) > 0 && count(2) > 0 && count(3) > 0, `all three versions live at once: ${count(1)}/${count(2)}/${count(3)}`)

  // The database records which version answered each turn: canary health is measured per version.
  const stats = Object.fromEntries((await store.runStats(tenant.id)).map(s => [s.spec_version, s.runs]))
  assert.deepEqual(stats, { v1: count(1), v2: count(2), v3: count(3) })

  // Sticky: a second message from the same person hits the same version.
  for (const [channel, id] of customers.slice(0, 20)) {
    const out = await rt.runTurn({ tenant: store.getTenant(tenant.id), channel, externalId: id, text: 'oi' })
    assert.equal(out.reply, `V${served.get(`${channel}:${id}`)}`)
  }

  // Next wave: alpha 20% → 50%. Everyone already on alpha stays there.
  await store.setRollout(tenant.id, { stable: 1, beta: { version: 2, percent: 30 }, alpha: { version: 3, percent: 50 } })
  for (const [channel, id] of customers) {
    if (served.get(`${channel}:${id}`) !== 3) continue
    assert.equal((await rt.runTurn({ tenant: store.getTenant(tenant.id), channel, externalId: id, text: 'oi' })).reply, 'V3')
  }

  // Final cut: v3 becomes stable for everyone, beta still running v2.
  await store.setRollout(tenant.id, { stable: 3, beta: { version: 2, percent: 30 }, alpha: null })
  for (const [channel, id] of customers.slice(0, 40)) {
    const out = await rt.runTurn({ tenant: store.getTenant(tenant.id), channel, externalId: id, text: 'oi' })
    assert.equal(out.reply, `V${assignRelease(store.getTenant(tenant.id), `${channel}:${id}`).version}`)
    assert.ok(['V2', 'V3'].includes(out.reply))
  }
  assert.ok((await store.listVersions(tenant.id)).find(v => v.version === 3).promoted_at, 'v3 is marked as having been stable')
})

// ── HTTP: the whole flow, permissions enforced on the server ────────────────

test('HTTP: submit → review (four eyes) → canary waves → promote → rollback', async t => {
  const app = await startApp()
  t.after(app.close)
  const imp = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'acme', spec: spec('V1') }) } })
  const id = imp.data.id
  const member = async (email, role) => (await app.api('POST', `/tenants/${id}/members`, { body: { email, role, issueToken: true } })).data.token
  const ed = await member('ed@acme.com', 'editor')
  const o1 = await member('o1@acme.com', 'owner')
  const o2 = await member('o2@acme.com', 'owner')
  assert.equal((await app.api('PUT', `/tenants/${id}/policy`, { body: { policy: { requireReleaseReview: true } } })).status, 200)
  const draft = async (token, welcome) => assert.equal((await app.api('PUT', `/tenants/${id}/draft`, { token, body: { spec: spec(welcome) } })).status, 200)
  const notes = { summary: 'Nova mensagem de boas-vindas', testing: 'Testei 5 conversas no playground' }
  const tenant = async () => (await app.api('GET', `/tenants/${id}`)).data

  await draft(ed, 'V2')
  const preview = await app.api('GET', `/tenants/${id}/releases/preview`, { token: ed })
  assert.ok(preview.data.changes.some(c => c.path === 'theme.welcome'))
  assert.match(preview.data.suggestedSummary, /Aparência/)
  assert.equal((await app.api('POST', `/tenants/${id}/releases`, { token: ed, body: { track: 'alpha', percent: 10 } })).status, 422, 'summary and testing are required under review')
  assert.equal((await app.api('POST', `/tenants/${id}/publish`, { token: ed, body: { note: 'x' } })).status, 422, 'the old publish route cannot skip review')
  const sub = await app.api('POST', `/tenants/${id}/releases`, { token: ed, body: { track: 'alpha', percent: 10, ...notes } })
  assert.deepEqual([sub.status, sub.data.version, sub.data.status], [200, 2, 'pending'])
  assert.equal((await app.api('POST', `/tenants/${id}/releases`, { token: ed, body: { track: 'alpha', percent: 10, ...notes } })).status, 409, 'same draft already in review')
  assert.equal((await tenant()).publishedVersion, 1, 'nothing reached customers yet')
  assert.equal((await tenant()).release.pending, 1)

  assert.equal((await app.api('POST', `/tenants/${id}/releases/2/review`, { token: ed, body: { decision: 'approve' } })).status, 403, 'an editor cannot approve')
  const detail = await app.api('GET', `/tenants/${id}/releases/2`, { token: o1 })
  assert.equal(detail.data.summary, notes.summary)
  assert.ok(detail.data.changes.length > 0)
  const ok = await app.api('POST', `/tenants/${id}/releases/2/review`, { token: o1, body: { decision: 'approve', note: 'ok' } })
  assert.deepEqual(ok.data.rollout.alpha, { version: 2, percent: 10 }, 'approval delivers where the author asked')
  assert.equal(ok.data.rollout.stable.percent, 90)

  // Waves: widening needs an approver; narrowing never waits.
  assert.equal((await app.api('PUT', `/tenants/${id}/rollout`, { token: ed, body: { alpha: { version: 2, percent: 50 } } })).status, 403)
  assert.equal((await app.api('PUT', `/tenants/${id}/rollout`, { token: o1, body: { alpha: { version: 2, percent: 50 } } })).status, 200)
  assert.equal((await app.api('PUT', `/tenants/${id}/rollout`, { token: ed, body: { alpha: { version: 2, percent: 20 } } })).status, 200, 'lowering is allowed')
  assert.equal((await app.api('PUT', `/tenants/${id}/rollout`, { token: o1, body: { alpha: { version: 2, percent: 60 }, beta: { version: 1, percent: 50 } } })).status, 422)

  // Different visitors see different versions from the public API right now.
  assert.equal((await app.api('PUT', `/tenants/${id}/rollout`, { token: o1, body: { alpha: { version: 2, percent: 100 } } })).status, 200)
  const site = async q => (await (await fetch(`${app.base}/press/v1/site/acme${q}`)).json()).theme.welcome
  assert.equal(await site('?visitor=visitor-0123456789abcdef'), 'V2')
  assert.equal(await site(''), 'V1', 'no visitor id: the stable version')
  assert.equal((await app.api('PUT', `/tenants/${id}/rollout`, { token: ed, body: { alpha: null } })).status, 200, 'an editor can halt a canary')
  assert.equal(await site('?visitor=visitor-0123456789abcdef'), 'V1')

  // Four eyes: the author may not approve their own version.
  await draft(o1, 'V3')
  assert.equal((await app.api('POST', `/tenants/${id}/releases`, { token: o1, body: { track: 'stable', ...notes } })).data.version, 3)
  assert.equal((await app.api('POST', `/tenants/${id}/releases/3/review`, { token: o1, body: { decision: 'approve' } })).status, 403)
  const promoted = await app.api('POST', `/tenants/${id}/releases/3/review`, { token: o2, body: { decision: 'approve' } })
  assert.equal(promoted.data.rollout.stable.version, 3)
  assert.equal((await tenant()).publishedVersion, 3)

  // Rollback to a former stable needs no approver; promoting a never-stable version does.
  assert.equal((await app.api('POST', `/tenants/${id}/rollback`, { token: ed, body: { version: 1 } })).status, 200)
  assert.equal((await tenant()).publishedVersion, 1)
  assert.equal((await tenant()).draft.theme.welcome, 'V3', 'rollback leaves the draft alone')
  assert.equal((await app.api('PUT', `/tenants/${id}/rollout`, { token: ed, body: { stable: 2 } })).status, 403)

  // Rejection needs a reason; rejected and withdrawn versions are never served.
  await draft(ed, 'V4')
  await app.api('POST', `/tenants/${id}/releases`, { token: ed, body: { track: 'beta', percent: 25, ...notes } })
  assert.equal((await app.api('POST', `/tenants/${id}/releases/4/review`, { token: o2, body: { decision: 'reject' } })).status, 422)
  assert.equal((await app.api('POST', `/tenants/${id}/releases/4/review`, { token: o2, body: { decision: 'reject', note: 'tom errado' } })).data.status, 'rejected')
  assert.equal((await app.api('PUT', `/tenants/${id}/rollout`, { token: o1, body: { beta: { version: 4, percent: 5 } } })).status, 422)
  await draft(ed, 'V5')
  await app.api('POST', `/tenants/${id}/releases`, { token: ed, body: { track: 'stable', ...notes } })
  assert.equal((await app.api('POST', `/tenants/${id}/releases/5/withdraw`, { token: ed })).data.status, 'withdrawn')

  const { data: rel } = await app.api('GET', `/tenants/${id}/releases`, { token: ed })
  assert.deepEqual(rel.versions.map(v => [v.version, v.status]), [[5, 'withdrawn'], [4, 'rejected'], [3, 'approved'], [2, 'approved'], [1, 'approved']])
  await app.store.auditQueue
  const actions = (await app.store.listAudit(id)).map(a => a.action)
  for (const a of ['release.submit', 'release.approve', 'release.reject', 'release.withdraw', 'release.rollout', 'tenant.rollback']) assert.ok(actions.includes(a), a)
})

test('HTTP: without review a submission goes out at once on its track', async t => {
  const app = await startApp()
  t.after(app.close)
  const { data: { id } } = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'fast', spec: spec('V1') }) } })
  await app.api('PUT', `/tenants/${id}/draft`, { body: { spec: spec('V2') } })
  const r = await app.api('POST', `/tenants/${id}/releases`, { body: { track: 'beta', percent: 25 } })
  assert.equal(r.data.status, 'approved')
  assert.deepEqual(r.data.rollout.beta, { version: 2, percent: 25 })
  assert.equal((await app.api('POST', `/tenants/${id}/releases`, { body: {} })).status, 409, 'nothing new to send')
})

test('HTTP: the draft is edited on purpose: revisions, no-op saves, restore, agent history', async t => {
  const app = await startApp()
  t.after(app.close)
  const agentSpec = (instructions, extra = {}) => ({ name: 'Acme', persona: 'p1', agents: [{ slug: 'vendas', name: 'Vendas', instructions }, { slug: 'suporte', name: 'Suporte' }], ...extra })
  const { data: imp } = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'edits', spec: agentSpec('i1') }) } })
  const id = imp.id
  const tenant = async () => (await app.api('GET', `/tenants/${id}`)).data
  const rev1 = imp.draftRevision
  assert.ok(rev1)

  // Saving what is already there writes nothing: no audit row, same revision.
  const audits = async () => (await app.store.auditQueue, await app.store.listAudit(id)).filter(a => a.action.startsWith('tenant.draft')).length
  const before = await audits()
  const same = await app.api('PUT', `/tenants/${id}/draft`, { body: { spec: agentSpec('i1'), baseRevision: rev1 } })
  assert.deepEqual([same.status, same.data.changed, same.data.draftRevision], [200, [], rev1])
  assert.equal(await audits(), before)

  // Two editors from the same revision: the second save is refused, not merged over the first.
  const a = await app.api('PUT', `/tenants/${id}/draft`, { body: { spec: agentSpec('i2'), baseRevision: rev1 } })
  assert.equal(a.status, 200)
  assert.notEqual(a.data.draftRevision, rev1)
  assert.match(a.data.draftEdit.by, /@/)
  const b = await app.api('PUT', `/tenants/${id}/draft`, { body: { spec: agentSpec('i3'), baseRevision: rev1 } })
  assert.equal(b.status, 409)
  assert.equal((await tenant()).draft.agents[0].instructions, 'i2')

  // Agents next to the stable version.
  await app.api('PUT', `/tenants/${id}/draft`, { body: { spec: { ...agentSpec('i2'), agents: [...agentSpec('i2').agents.slice(0, 1), { slug: 'financeiro', name: 'Financeiro' }] } } })
  const { data: view } = await app.api('GET', `/tenants/${id}/agents`)
  assert.deepEqual(view.agents.map(x => [x.slug, x.kind]), [['vendas', 'changed'], ['financeiro', 'new']])
  assert.deepEqual(view.removed.map(x => x.slug), ['suporte'])
  assert.ok(view.agents[0].changes.some(c => c.path === 'instructions'))

  // v2 and v3 change vendas; v3 also changes the shared persona.
  await app.api('POST', `/tenants/${id}/releases`, { body: { track: 'stable' } })
  await app.api('PUT', `/tenants/${id}/draft`, { body: { spec: { ...agentSpec('i4', { persona: 'p2' }), agents: [{ slug: 'vendas', name: 'Vendas', instructions: 'i4' }, { slug: 'financeiro', name: 'Financeiro' }] } } })
  await app.api('POST', `/tenants/${id}/releases`, { body: { track: 'stable' } })
  const { data: h } = await app.api('GET', `/tenants/${id}/agents/vendas/history`)
  assert.deepEqual(h.versions.map(v => [v.version, v.kind]), [[3, 'changed'], [2, 'changed'], [1, 'created']])
  assert.deepEqual(h.versions[0].shared, ['persona'])
  assert.equal(h.versions[0].stage, 'stable')
  assert.equal(h.versions[2].agent.instructions, 'i1')
  assert.equal(h.draft.kind, 'same')
  const { data: hs } = await app.api('GET', `/tenants/${id}/agents/suporte/history`)
  assert.deepEqual(hs.versions.map(v => [v.version, v.kind]), [[2, 'removed'], [1, 'created']])

  // Restore one agent from v1 into the draft: the rest of the draft stays, customers see nothing yet.
  const rev = (await tenant()).draftRevision
  const r = await app.api('POST', `/tenants/${id}/draft/restore`, { body: { version: 1, agent: 'vendas', baseRevision: rev } })
  assert.equal(r.status, 200)
  assert.deepEqual(r.data.draft.agents.map(x => [x.slug, x.instructions]), [['vendas', 'i1'], ['financeiro', undefined]])
  assert.equal(r.data.draft.persona, 'p2')
  assert.equal(r.data.draftEdit.restoredFrom, 1)
  assert.equal(r.data.publishedVersion, 3)
  assert.equal((await app.api('POST', `/tenants/${id}/draft/restore`, { body: { version: 1, agent: 'vendas', baseRevision: rev } })).status, 409, 'stale revision')
  assert.equal((await app.api('POST', `/tenants/${id}/draft/restore`, { body: { version: 3, agent: 'suporte' } })).status, 404)
  // The whole spec of v1.
  const all = await app.api('POST', `/tenants/${id}/draft/restore`, { body: { version: 1 } })
  assert.deepEqual(all.data.draft.agents.map(x => x.slug), ['vendas', 'suporte'])
  assert.equal(all.data.draft.persona, 'p1')
  assert.ok((await app.store.listAudit(id)).some(x => x.action === 'tenant.draft.restore' && x.detail.version === 1))

  // Restoring is an edit: an attendant cannot do it.
  const att = (await app.api('POST', `/tenants/${id}/members`, { body: { email: 'at@acme.com', role: 'attendant', issueToken: true } })).data.token
  assert.equal((await app.api('POST', `/tenants/${id}/draft/restore`, { token: att, body: { version: 3 } })).status, 403)
})

test('HTTP: a blueprint re-import under review becomes a pending version', async t => {
  const app = await startApp()
  t.after(app.close)
  const bp = welcome => ({ yaml: JSON.stringify({ slug: 'bp', spec: spec(welcome), policy: { requireReleaseReview: true } }) })
  const first = await app.api('POST', '/tenants/import', { body: bp('V1') })
  assert.equal(first.data.pendingVersion, 1)
  assert.equal(first.data.publishedVersion, 0, 'not live until approved')
})

test('HTTP: each construct part is its own pull request, rebased when another part landed first', async t => {
  const app = await startApp()
  t.after(app.close)
  const base = { name: 'Acme', persona: 'p', rules: ['r1'], agents: [{ slug: 'a', name: 'A', instructions: 'i1' }], theme: { welcome: 'V1' } }
  const { data: imp } = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'parts', spec: base }) } })
  const id = imp.id
  const live = () => app.store.getTenant(id).published
  assert.equal((await app.api('PUT', `/tenants/${id}/policy`, { body: { policy: { requireReleaseReview: true, allowSelfApproval: true } } })).status, 200)

  const open = async section => (await app.api('POST', `/tenants/${id}/branches`, { body: { section } })).data
  const first = await open('agents')
  const second = await open('agents')
  assert.equal(first.sections.agents.branch.id, second.sections.agents.branch.id, 'edit resumes the open branch')
  const agentsDraft = structuredClone(first.draft)
  agentsDraft.agents[0].instructions = 'i2'
  const saved = await app.api('PUT', `/tenants/${id}/branches/${first.sections.agents.branch.id}`, { body: { spec: agentsDraft, baseRevision: first.sections.agents.branch.revision } })
  assert.deepEqual([saved.status, saved.data.changed], [200, ['agents']])
  const pubA = await app.api('POST', `/tenants/${id}/sections/agents/publish`, { body: { note: 'agentes' } })
  assert.deepEqual([pubA.status, pubA.data.status, pubA.data.section], [200, 'pending', 'agents'])

  const themeTenant = await open('theme')
  const themeDraft = structuredClone(themeTenant.draft)
  themeDraft.theme = { ...themeDraft.theme, welcome: 'V2' }
  assert.equal((await app.api('PUT', `/tenants/${id}/branches/${themeTenant.sections.theme.branch.id}`, { body: { spec: themeDraft, baseRevision: themeTenant.sections.theme.branch.revision } })).status, 200)
  const pubT = await app.api('POST', `/tenants/${id}/sections/theme/publish`, { body: {} })
  assert.equal(pubT.data.status, 'pending')
  assert.notEqual(pubT.data.version, pubA.data.version)
  assert.equal((await app.api('GET', `/tenants/${id}`)).data.publishedVersion, 1, 'review holds both parts')

  const agentsDiff = await app.api('GET', `/tenants/${id}/releases/${pubA.data.version}`)
  assert.equal(agentsDiff.data.section, 'agents')
  assert.ok(agentsDiff.data.changes.some(c => c.path.includes('instructions')))
  assert.equal(agentsDiff.data.changes.some(c => c.path.startsWith('theme')), false)

  const approvedA = await app.api('POST', `/tenants/${id}/releases/${pubA.data.version}/review`, { body: { decision: 'approve' } })
  assert.equal(approvedA.data.rollout.stable.version, pubA.data.version)
  assert.equal(live().agents[0].instructions, 'i2')
  assert.equal(live().theme.welcome, 'V1', 'the agents pull request does not carry the theme')

  const themeDiff = await app.api('GET', `/tenants/${id}/releases/${pubT.data.version}`)
  assert.ok(themeDiff.data.changes.some(c => c.path === 'theme.welcome'))
  assert.equal(themeDiff.data.changes.some(c => c.path.startsWith('agents')), false, 'a later agents merge is not shown as a revert')
  const approvedT = await app.api('POST', `/tenants/${id}/releases/${pubT.data.version}/review`, { body: { decision: 'approve' } })
  assert.equal(approvedT.data.rollout.stable.version, pubT.data.version)
  assert.equal(live().agents[0].instructions, 'i2', 'approving theme keeps the agents that landed while it waited')
  assert.equal(live().theme.welcome, 'V2')

  const rulesTenant = await open('rules')
  const rulesDraft = structuredClone(rulesTenant.draft)
  rulesDraft.rules = ['nova']
  await app.api('PUT', `/tenants/${id}/branches/${rulesTenant.sections.rules.branch.id}`, { body: { spec: rulesDraft, baseRevision: rulesTenant.sections.rules.branch.revision } })
  const discarded = await app.api('POST', `/tenants/${id}/branches/${rulesTenant.sections.rules.branch.id}/discard`)
  assert.equal(discarded.status, 200)
  assert.deepEqual(discarded.data.draft.rules, ['r1'])
  assert.equal(discarded.data.draft.agents[0].instructions, 'i2', 'discarding rules leaves agents alone')
  assert.equal((await app.api('POST', `/tenants/${id}/sections/channels/publish`, { body: {} })).status, 409, 'an unchanged part is not a pull request')

  const ed = (await app.api('POST', `/tenants/${id}/members`, { body: { email: 'ed@parts.com', role: 'editor', issueToken: true } })).data.token
  assert.equal((await app.api('POST', `/tenants/${id}/branches`, { token: ed, body: { section: 'channels' } })).status, 403)
  assert.equal((await app.api('POST', `/tenants/${id}/branches`, { token: ed, body: { section: 'agents' } })).status, 200)
})

test('HTTP: with review off, a part merges onto the configured slice', async t => {
  const app = await startApp()
  t.after(app.close)
  const { data: { id } } = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'slice', spec: spec('V1') }) } })
  assert.equal((await app.api('PUT', `/tenants/${id}/policy`, { body: { policy: { releaseTrack: 'beta', releasePercent: 15 } } })).status, 200)
  const opened = (await app.api('POST', `/tenants/${id}/branches`, { body: { section: 'theme' } })).data
  const draft = structuredClone(opened.draft)
  draft.theme = { ...draft.theme, welcome: 'V2' }
  await app.api('PUT', `/tenants/${id}/branches/${opened.sections.theme.branch.id}`, { body: { spec: draft, baseRevision: opened.sections.theme.branch.revision } })
  const pub = await app.api('POST', `/tenants/${id}/sections/theme/publish`, { body: {} })
  assert.equal(pub.data.status, 'approved')
  assert.deepEqual(pub.data.rollout.beta, { version: pub.data.version, percent: 15 })
  assert.equal(app.store.getTenant(id).publishedVersion, 1)
  assert.equal(app.store.getTenant(id).published.theme.welcome, 'V1')
  assert.equal((await app.store.getVersion(id, pub.data.version)).theme.welcome, 'V2')
  assert.equal((await app.api('POST', `/tenants/${id}/sections/theme/publish`, { body: {} })).status, 409, 'the slice already has this part')

  const agents = (await app.api('POST', `/tenants/${id}/branches`, { body: { section: 'agents' } })).data
  const agentsDraft = structuredClone(agents.draft)
  agentsDraft.agents[0].instructions = 'i2'
  await app.api('PUT', `/tenants/${id}/branches/${agents.sections.agents.branch.id}`, { body: { spec: agentsDraft, baseRevision: agents.sections.agents.branch.revision } })
  const pubA = await app.api('POST', `/tenants/${id}/sections/agents/publish`, { body: {} })
  assert.equal(pubA.data.status, 'approved')
  assert.equal(pubA.data.rollout.beta.version, pubA.data.version)
  const onBeta = await app.store.getVersion(id, pubA.data.version)
  assert.equal(onBeta.theme.welcome, 'V2', 'the agents pull request keeps the theme already on this slice')
  assert.equal(onBeta.agents[0].instructions, 'i2')
  assert.equal(app.store.getTenant(id).published.theme.welcome, 'V1')
  assert.equal(app.store.getTenant(id).published.agents[0].instructions, undefined)

  const fresh = await app.api('POST', '/tenants', { body: { name: 'Primeiro', slug: 'primeiro' } })
  assert.equal(fresh.data.publishedVersion, 0)
  const branch = (await app.api('POST', `/tenants/${fresh.data.id}/branches`, { body: { section: 'theme' } })).data
  const whole = structuredClone(branch.draft)
  whole.theme = { ...whole.theme, welcome: 'olá' }
  await app.api('PUT', `/tenants/${fresh.data.id}/branches/${branch.sections.theme.branch.id}`, { body: { spec: whole, baseRevision: branch.sections.theme.branch.revision } })
  const first = await app.api('POST', `/tenants/${fresh.data.id}/sections/theme/publish`, { body: {} })
  assert.equal(first.data.status, 'approved')
  const shipped = app.store.getTenant(fresh.data.id)
  assert.equal(shipped.publishedVersion, 1)
  assert.equal(shipped.published.theme.welcome, 'olá')
  assert.ok(shipped.published.agents.length >= 1, 'the first version ships the whole client')
})

test('HTTP: an approver retargeting a part to stable never ships what only a canary carries', async t => {
  const app = await startApp()
  t.after(app.close)
  const base = { name: 'Acme', agents: [{ slug: 'a', name: 'A', instructions: 'i1' }], theme: { welcome: 'V1' } }
  const { data: { id } } = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'retarget', spec: base }) } })
  assert.equal((await app.api('PUT', `/tenants/${id}/policy`, { body: { policy: { requireReleaseReview: true, allowSelfApproval: true, releaseTrack: 'beta', releasePercent: 20 } } })).status, 200)
  const edit = async (section, mutate) => {
    const opened = (await app.api('POST', `/tenants/${id}/branches`, { body: { section } })).data
    const draft = structuredClone(opened.draft)
    mutate(draft)
    assert.equal((await app.api('PUT', `/tenants/${id}/branches/${opened.sections[section].branch.id}`, { body: { spec: draft, baseRevision: opened.sections[section].branch.revision } })).status, 200)
    return (await app.api('POST', `/tenants/${id}/sections/${section}/publish`, { body: {} })).data
  }
  const theme = await edit('theme', d => { d.theme = { ...d.theme, welcome: 'V2' } })
  assert.equal((await app.api('POST', `/tenants/${id}/releases/${theme.version}/review`, { body: { decision: 'approve' } })).data.rollout.beta.version, theme.version)
  const agents = await edit('agents', d => { d.agents[0].instructions = 'i2' })
  assert.equal(agents.status, 'pending')
  const ok = await app.api('POST', `/tenants/${id}/releases/${agents.version}/review`, { body: { decision: 'approve', rollout: { track: 'stable' } } })
  assert.equal(ok.status, 200)
  const live = app.store.getTenant(id).published
  assert.equal(live.agents[0].instructions, 'i2')
  assert.equal(live.theme.welcome, 'V1', 'the theme still only on beta must not reach stable through the agents part')
})

test('HTTP: a direct merge that cannot be delivered leaves no orphan version', async t => {
  const app = await startApp()
  t.after(app.close)
  const { data: { id } } = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'orphan', spec: spec('V1') }) } })
  await app.api('PUT', `/tenants/${id}/draft`, { body: { spec: spec('V2') } })
  assert.equal((await app.api('POST', `/tenants/${id}/releases`, { body: { track: 'alpha', percent: 90 } })).data.rollout.alpha.percent, 90)
  assert.equal((await app.api('PUT', `/tenants/${id}/policy`, { body: { policy: { releaseTrack: 'beta', releasePercent: 20 } } })).status, 200)
  const before = (await app.store.listVersions(id)).length
  const opened = (await app.api('POST', `/tenants/${id}/branches`, { body: { section: 'theme' } })).data
  const draft = structuredClone(opened.draft)
  draft.theme = { ...draft.theme, welcome: 'V3' }
  await app.api('PUT', `/tenants/${id}/branches/${opened.sections.theme.branch.id}`, { body: { spec: draft, baseRevision: opened.sections.theme.branch.revision } })
  const pub = await app.api('POST', `/tenants/${id}/sections/theme/publish`, { body: {} })
  assert.equal(pub.status, 422)
  assert.match(pub.data.error ?? JSON.stringify(pub.data), /100%/)
  assert.equal((await app.store.listVersions(id)).length, before, 'no approved-but-undelivered version')
  assert.equal((await app.store.getBranch(id, opened.sections.theme.branch.id)).status, 'open', 'the branch stays open to fix and retry')
  await app.api('PUT', `/tenants/${id}/draft`, { body: { spec: spec('V4') } })
  assert.equal((await app.api('POST', `/tenants/${id}/releases`, { body: { track: 'beta', percent: 20 } })).status, 422)
  assert.equal((await app.store.listVersions(id)).length, before)
})

test('HTTP: a draft written outside the rascunho routes keeps every rascunho equal to it', async t => {
  const app = await startApp()
  t.after(app.close)
  const base = { name: 'Acme', agents: [{ slug: 'a', name: 'A', instructions: 'i1' }], theme: { welcome: 'V1' } }
  const { data: { id } } = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'sync', spec: base }) } })
  const opened = (await app.api('POST', `/tenants/${id}/branches`, { body: { section: 'theme' } })).data
  const d1 = structuredClone(opened.draft)
  d1.theme = { welcome: 'V2' }
  await app.api('PUT', `/tenants/${id}/branches/${opened.sections.theme.branch.id}`, { body: { spec: d1, baseRevision: opened.sections.theme.branch.revision } })
  // Someone saves the whole draft (old API, the assistant, another tab): theme V3 and an agents change.
  const d2 = structuredClone(d1)
  d2.theme = { welcome: 'V3' }
  d2.agents[0].instructions = 'i2'
  assert.equal((await app.api('PUT', `/tenants/${id}/draft`, { body: { spec: d2 } })).status, 200)
  const view = (await app.api('GET', `/tenants/${id}`)).data
  assert.equal(view.sections.theme.changes, 1)
  assert.ok(view.sections.agents.branch, 'a changed part without a rascunho gets one')
  const preview = (await app.api('GET', `/tenants/${id}/sections/theme/preview`)).data
  assert.equal(preview.changes.find(c => c.path === 'theme.welcome').after, 'V3', 'publishing ships what the page shows')
  const pub = await app.api('POST', `/tenants/${id}/sections/theme/publish`, { body: {} })
  assert.equal(app.store.getTenant(id).published.theme.welcome, 'V3')
  assert.equal(app.store.getTenant(id).published.agents[0].instructions, 'i1', 'the theme publication does not carry agents')
  assert.equal(pub.status, 200)

  assert.equal((await app.api('PUT', `/tenants/${id}/policy`, { body: { policy: { requireReleaseReview: true, allowSelfApproval: true } } })).status, 200)
  assert.equal((await app.api('POST', `/tenants/${id}/sections/agents/publish`, { body: {} })).data.status, 'pending')
  const d3 = structuredClone(app.store.getTenant(id).draft)
  d3.agents[0].instructions = 'i3'
  assert.equal((await app.api('PUT', `/tenants/${id}/draft`, { body: { spec: d3 } })).status, 409, 'a part in review cannot change under the reviewer')
})

test('HTTP: plugins are not versioned; only approvers may turn one on under review, anyone allowed may turn it off', async t => {
  const app = await startApp()
  t.after(app.close)
  const { default: calculator } = await import('../plugins/calculator/index.js')
  app.registry.registerPlugin(calculator.pressPlugin, { source: 'test' })
  const { data: { id } } = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'plug', spec: spec('V1') }) } })
  const member = async (email, role) => (await app.api('POST', `/tenants/${id}/members`, { body: { email, role, issueToken: true } })).data.token
  const ed = await member('ed@plug.com', 'editor')
  const owner = await member('own@plug.com', 'owner')
  const plugin = (await app.api('GET', `/tenants/${id}`)).data.plugins.find(p => !p.enabled && !p.required && p.tools?.length && p.allowedGlobally && !p.missingSecrets.length)
  assert.ok(plugin, 'a plugin with tools to toggle')
  assert.equal((await app.api('PUT', `/tenants/${id}/policy`, { body: { policy: { requireReleaseReview: true } } })).status, 200)
  // Every built-in role that may toggle plugins is also an approver; the server gate keeps it so for custom roles.
  for (const [role, grants] of Object.entries((await import('../packages/core/src/policy.js')).TENANT_ROLES)) {
    if (grants.grants.includes('plugins.toggle')) assert.ok(grants.grants.includes('tenant.release.approve'), `${role} toggles plugins, so it must be an approver`)
  }
  assert.equal((await app.api('PUT', `/tenants/${id}/plugins/${plugin.id}`, { token: ed, body: { enabled: true } })).status, 403)
  assert.equal((await app.api('PUT', `/tenants/${id}/plugins/${plugin.id}`, { token: owner, body: { enabled: true } })).status, 200)
  assert.equal((await app.api('PUT', `/tenants/${id}/plugins/${plugin.id}`, { token: owner, body: { enabled: false } })).status, 200, 'turning off never waits')
  assert.ok((await app.store.listAudit(id)).some(a => a.action === 'plugin.update'), 'every change is audited')
})

// ── migration of a database created before releases ───────────────────────

test('PgStore migrates old version rows: all marked as former stable, exactly once', async t => {
  const { newPool } = await import('../packages/core/src/db.js')
  const { PgStore } = await import('../packages/core/src/pgstore.js')
  const schema = `t_${randomBytes(6).toString('hex')}`
  const admin = await newPool({ connectionString: TEST_DATABASE_URL, max: 1 })
  await admin.query(`CREATE SCHEMA ${schema}`)
  await admin.end()
  const pool = await newPool({ connectionString: TEST_DATABASE_URL, options: `-c search_path=${schema},public`, max: 2 })
  t.after(async () => { await pool.query(`DROP SCHEMA ${schema} CASCADE`); await pool.end() })
  await pool.query(`CREATE TABLE press_tenants (id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      draft TEXT NOT NULL, published TEXT, published_version INTEGER NOT NULL DEFAULT 0, policy TEXT NOT NULL DEFAULT '{}', public_key TEXT UNIQUE NOT NULL,
      created_at TEXT NOT NULL DEFAULT '2025-01-01 00:00:00', updated_at TEXT NOT NULL DEFAULT '2025-01-01 00:00:00');
    CREATE TABLE press_tenant_versions (tenant_id TEXT NOT NULL REFERENCES press_tenants(id) ON DELETE CASCADE, version INTEGER NOT NULL, spec TEXT NOT NULL,
      note TEXT, published_by TEXT, created_at TEXT NOT NULL DEFAULT '2025-01-01 00:00:00', PRIMARY KEY (tenant_id, version));
    INSERT INTO press_tenants(id, slug, name, draft, published, published_version, public_key) VALUES ('t1', 'old', 'Old', '{"name":"Old"}', '{"name":"Old"}', 2, 'pk_old');
    INSERT INTO press_tenant_versions(tenant_id, version, spec) VALUES ('t1', 1, '{"name":"Old"}'), ('t1', 2, '{"name":"Old"}');`)
  const store = new PgStore({ pool })
  await store.init()
  assert.deepEqual(store.getTenant('t1').rollout, {})
  const versions = await store.listVersions('t1')
  assert.deepEqual(versions.map(v => [v.version, v.status, !!v.promoted_at]), [[2, 'approved', true], [1, 'approved', true]])
  await store.updateDraft('t1', { name: 'Old', persona: 'nova' })
  assert.equal(await store.submitRelease('t1', { track: 'alpha', percent: 5, by: 'x', status: 'pending' }), 3)
  const again = new PgStore({ pool })
  await again.init()
  assert.equal((await again.listVersions('t1')).find(v => v.version === 3).promoted_at, null, 'the backfill does not run twice')
})

test('HTTP: a version cut carries only the parts picked; the rest stays saved for a later cut', async t => {
  const app = await startApp()
  t.after(app.close)
  const base = { name: 'Acme', rules: ['r1'], agents: [{ slug: 'a', name: 'A', instructions: 'i1' }], theme: { welcome: 'V1' } }
  const { data: { id } } = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'cut', spec: base }) } })
  assert.equal((await app.api('PUT', `/tenants/${id}/policy`, { body: { policy: { requireReleaseReview: true, allowSelfApproval: true, releaseMode: 'advanced' } } })).status, 200)
  const edit = async (section, mutate) => {
    const opened = (await app.api('POST', `/tenants/${id}/branches`, { body: { section } })).data
    const draft = structuredClone(opened.draft)
    mutate(draft)
    assert.equal((await app.api('PUT', `/tenants/${id}/branches/${opened.sections[section].branch.id}`, { body: { spec: draft, baseRevision: opened.sections[section].branch.revision } })).status, 200)
  }
  await edit('agents', d => { d.agents[0].instructions = 'i2' })
  await edit('theme', d => { d.theme = { ...d.theme, welcome: 'V2' } })
  await edit('rules', d => { d.rules = ['r1', 'r2'] })

  const preview = (await app.api('GET', `/tenants/${id}/cut/preview?sections=agents,theme`)).data
  assert.deepEqual(preview.picked, ['agents', 'theme'])
  assert.deepEqual(Object.keys(preview.parts).filter(k => preview.parts[k].ready), ['agents', 'rules', 'theme'])
  assert.equal(preview.changes.some(c => c.path.startsWith('rules')), false, 'held parts stay out of the diff')
  assert.equal(preview.nextVersion, 2)

  assert.equal((await app.api('POST', `/tenants/${id}/cut`, { body: { sections: [] } })).status, 409, 'an empty cut is refused')
  assert.equal((await app.api('POST', `/tenants/${id}/cut`, { body: { sections: ['bogus'] } })).status, 400)
  const cut = await app.api('POST', `/tenants/${id}/cut`, { body: { sections: ['theme', 'agents'] } })
  assert.equal(cut.status, 200)
  assert.deepEqual([cut.data.status, cut.data.section, cut.data.held], ['pending', 'agents,theme', ['rules']])
  assert.equal((await app.api('POST', `/tenants/${id}/cut`, { body: { sections: ['agents', 'rules'] } })).status, 409, 'a part already in review cannot join another cut')

  const view = (await app.api('GET', `/tenants/${id}`)).data
  assert.deepEqual([view.sections.agents.branch.status, view.sections.theme.branch.status, view.sections.rules.branch.status], ['review', 'review', 'open'])
  const detail = (await app.api('GET', `/tenants/${id}/releases/${cut.data.version}`)).data
  assert.deepEqual(detail.sections, ['agents', 'theme'])
  assert.equal(detail.changes.some(c => c.path.startsWith('rules')), false)

  assert.equal((await app.api('POST', `/tenants/${id}/releases/${cut.data.version}/review`, { body: { decision: 'approve' } })).status, 200)
  const live = app.store.getTenant(id).published
  assert.deepEqual([live.agents[0].instructions, live.theme.welcome, live.rules], ['i2', 'V2', ['r1']], 'rules wait for a future cut')
  assert.equal(app.store.getTenant(id).draft.rules.length, 2, 'the held change is not lost')

  const rest = await app.api('POST', `/tenants/${id}/cut`, { body: { sections: 'all' } })
  assert.deepEqual([rest.status, rest.data.sections], [200, ['rules']], 'simple publish takes everything still waiting')
  await app.api('POST', `/tenants/${id}/releases/${rest.data.version}/review`, { body: { decision: 'approve' } })
  assert.deepEqual(app.store.getTenant(id).published.rules, ['r1', 'r2'])
  assert.equal((await app.api('POST', `/tenants/${id}/cut`, { body: {} })).status, 409, 'nothing left to publish')
})

test('policy: releaseMode is a per-client preference, simple by default', async () => {
  const { effectivePolicy, validateLocalPolicy, validateGlobalPolicy } = await import('../packages/core/src/policy.js')
  assert.equal(effectivePolicy({}, {}).releaseMode, 'simple')
  assert.equal(effectivePolicy({ releaseMode: 'advanced' }, {}).releaseMode, 'advanced')
  assert.equal(effectivePolicy({ releaseMode: 'advanced' }, { releaseMode: 'simple' }).releaseMode, 'simple')
  assert.deepEqual(validateLocalPolicy({}, { releaseMode: 'advanced' }), [])
  assert.equal(validateLocalPolicy({}, { releaseMode: 'git' }).length, 1)
  assert.equal(validateGlobalPolicy({ releaseMode: 'x' }).length, 1)
})
