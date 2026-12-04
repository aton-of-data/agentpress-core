// node --test test/telemetry.test.mjs — telemetry core, the Postgres sink, the observability plugin's pure logic.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Telemetry, sanitize, scrubPii, canonicalJson, whereClause, bucketFor } from '../packages/core/src/telemetry.js'
import { createTelemetry } from '../packages/core/src/telemetry-host.js'
import { PgTelemetrySink } from '../packages/core/src/telemetry-pg.js'
import { TEST_DATABASE_URL } from './helpers.mjs'
import { evaluateMonitor, normalizeMonitors, toDatadog, toOtlp, signBody } from '../plugins/observability/index.js'

const settingsMap = () => { const m = new Map(); return { get: (k, d) => m.get(k) ?? d, set: (k, v) => m.set(k, v) } }

// pg is a dependency of agentpress-platform, not of the workspace root.
const pg = createRequire(new URL('../packages/core/package.json', import.meta.url))('pg')
const pgPool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 3 })
after(() => pgPool.end())

const makeSink = async () => {
  await pgPool.query('DROP TABLE IF EXISTS press_telemetry; DROP TABLE IF EXISTS press_telemetry_meta')
  return new PgTelemetrySink({ pool: pgPool })
}

async function make(config = {}) {
  const audits = []
  const t = new Telemetry({ sink: await makeSink(), settings: settingsMap(), audit: (...a) => audits.push(a), config: { flushMs: 0, ...config } })
  await t.init()
  return { t, audits }
}

test('redaction: secrets masked in every mode, PII scrubbed unless full, content follows the mode', () => {
  const opts = mode => ({ mode, maxContentChars: 50 })
  const v = { authorization: 'Bearer abc', api_key: 'k', inputTokens: 12, input: 'meu cpf é 123.456.789-09 e email a@b.com', note: 'ligue (11) 91234-5678' }
  const red = sanitize(v, opts('redacted'))
  assert.equal(red.authorization, '[redacted]')
  assert.equal(red.api_key, '[redacted]')
  assert.equal(red.inputTokens, 12, 'numeric counters are not secrets')
  assert.match(red.input, /\[cpf\].*\[email\]/)
  assert.match(red.note, /\[phone\]/)
  assert.match(sanitize(v, opts('none')).input, /^\[omitted: \d+ chars\]$/)
  assert.match(sanitize(v, opts('full')).input, /123\.456\.789-09/)
  assert.equal(sanitize(v, opts('full')).authorization, '[redacted]')
  assert.equal(scrubPii('cartão 4111 1111 1111 1111'), 'cartão [card]')
  assert.equal(scrubPii('CNPJ 12.345.678/0001-90'), 'CNPJ [cnpj]')
  assert.equal(sanitize('a\u0000b', opts('full')), 'ab', 'NUL never reaches Postgres')
  const pasted = { input: 'minha chave sk-proj-AbC123xyz987TESTKEY0000', note: 'AKIAIOSFODNN7EXAMPLE' }
  for (const mode of ['redacted', 'full']) {
    assert.equal(sanitize(pasted, opts(mode)).input, 'minha chave [secret]', `pasted keys masked in ${mode}`)
    assert.equal(sanitize(pasted, opts(mode)).note, '[secret]')
  }
  assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }), '{"a":[{"c":3,"d":2}],"b":1}')
})

test('where clause: every value is a parameter, LIKE wildcards are escaped', () => {
  const w = whereClause({ tenantId: 't1', name: 'turn,llm.call', q: "50%_'x" }, { ph: i => `$${i}`, like: 'ILIKE', attrsText: 'attrs::text' })
  assert.doesNotMatch(w.sql, /t1|50%/)
  assert.match(w.sql, /tenant_id = \$1/)
  assert.match(w.sql, /name IN \(\$2, \$3\)/)
  assert.ok(w.params.includes('%50\\%\\_\'x%'))
  assert.equal(bucketFor(3_600_000), 60_000)
  assert.equal(bucketFor(86_400_000), 1_800_000)
})

{
  test(`postgres: spans nest, inherit facets and land in one trace`, async () => {
    const { t } = await make()
    const turn = t.span('turn', { tenantId: 'T', conversationId: 'C', attrs: { input: 'oi' } })
    const run = turn.child('agent.run', { agentSlug: 'vendas', model: 'flash' })
    const llm = run.child('llm.call', { attrs: { step: 1 } })
    llm.end({ attrs: { inputTokens: 100, cachedTokens: 50, outputTokens: 20, costUsd: 0.001 } })
    const tool = run.child('tool.call', { tool: 'knowledge_search', pluginId: 'knowledge' })
    tool.log('warn', 'lento')
    tool.end({ status: 'error', attrs: { error: 'timeout' } })
    run.end()
    turn.end({ status: 'completed', attrs: { firstTokenMs: 300, costUsd: 0.001 } })
    await t.flush()
    const rows = await t.trace(turn.traceId, 'T')
    assert.equal(rows.length, 5)
    const by = n => rows.find(r => r.name === n)
    assert.equal(by('llm.call').agentSlug, 'vendas', 'agent inherited from agent.run')
    assert.equal(by('llm.call').parentId, run.spanId)
    assert.equal(by('tool.call').level, 'error')
    assert.equal(by('log').parentId, tool.spanId)
    assert.equal((await t.trace(turn.traceId, 'OTHER')).length, 0, 'a trace never leaks to another tenant')
    const m = await t.metrics({ tenantId: 'T', from: Date.now() - 3_600_000, to: Date.now() + 1000 })
    assert.equal(m.totals.turns, 1)
    assert.equal(m.totals.llmCalls, 1)
    assert.equal(m.totals.toolErrors, 1)
    assert.equal(m.totals.cachedTokens, 50)
    assert.equal(m.byTool[0].tool, 'knowledge_search')
    assert.equal(m.totals.ttftP50Ms, 300)
    assert.equal(m.topErrors[0].message, 'timeout')
    const facets = await t.facets({ tenantId: 'T' })
    assert.ok(facets.name.some(f => f.value === 'tool.call'))
    const found = await t.query({ tenantId: 'T', q: 'timeout' })
    assert.deepEqual(found.map(r => r.name), ['tool.call'])
  })

  test(`postgres: hash chain detects edits, deletions and inserts; erasure and pruning keep it valid`, async () => {
    const { t, audits } = await make()
    for (let i = 0; i < 6; i++) t.event('e', { tenantId: i % 2 ? 'A' : 'B', ts: Date.now() - (6 - i) * 86_400_000, attrs: { i, input: `msg ${i}` } })
    await t.flush()
    assert.deepEqual(await t.verify(), { ok: true, rows: 6, erased: 0, brokenAt: null })

    assert.equal(await t.eraseTenant('A'), 3)
    const v = await t.verify()
    assert.equal(v.ok, true, 'erasing content keeps the chain verifiable')
    assert.equal(v.erased, 3)
    assert.ok(audits.some(a => a[1] === 'telemetry.erase'))

    t.configure({ retentionDays: 3 })
    const p = await t.prune()
    assert.ok(p.deleted >= 2)
    assert.equal((await t.verify()).ok, true, 'pruning re-anchors the chain')
    t.event('after-prune')
    await t.flush()
    assert.equal((await t.verify()).ok, true, 'new rows extend the re-anchored chain')

    const exec = sql => pgPool.query(sql)
    const seqs = (await t.query({}, 100)).map(r => r.seq).sort((a, b) => a - b)
    await exec(`UPDATE press_telemetry SET status = 'forged' WHERE seq = ${seqs[1]}`)
    assert.equal((await t.verify()).brokenAt, seqs[1])
    await exec(`UPDATE press_telemetry SET status = NULL WHERE seq = ${seqs[1]}`)
    assert.equal((await t.verify()).ok, true)
    await exec(`DELETE FROM press_telemetry WHERE seq = ${seqs[1]}`)
    assert.equal((await t.verify()).reason, 'prev_hash_mismatch')
  })
}

{
  test('postgres: two writers (two processes, a rolling deploy) extend ONE chain', async () => {
    const { t: a } = await make()
    const b = new Telemetry({ sink: new PgTelemetrySink({ pool: pgPool }), config: { flushMs: 0 } })
    await b.init()
    const writes = []
    for (let i = 0; i < 20; i++) {
      (i % 2 ? a : b).event('w', { attrs: { i } })
      writes.push((i % 2 ? a : b).flush())
    }
    await Promise.all(writes)
    assert.deepEqual(await a.verify(), { ok: true, rows: 20, erased: 0, brokenAt: null })
  })
}

test('host: Postgres down at boot keeps buffering within the bound and attaches once it is back', async () => {
  const store = { getSetting: (_k, d) => d, setSetting() {}, audit() {} }
  const warns = []
  let attempts = 0
  const openSink = async () => {
    if (++attempts < 3) throw new Error('ECONNREFUSED')
    return makeSink()
  }
  const { telemetry, attached } = createTelemetry({ store, logger: { warn: (...a) => warns.push(a), info() {} }, config: { flushMs: 0 }, env: {}, openSink, retry: { initialMs: 5, maxMs: 10 } })
  for (let i = 0; i < 20_050; i++) telemetry.event('boot', { attrs: { i } })
  assert.equal(telemetry.buffer.length, 20_000, 'the buffer is bounded')
  assert.equal(telemetry.dropped, 50)
  assert.equal(telemetry.ready, false)
  await attached
  assert.equal(attempts, 3, 'retried until the sink opened')
  assert.equal(warns.length, 2)
  assert.equal(telemetry.ready, true)
  while (telemetry.buffer.length) await telemetry.flush()
  assert.equal((await telemetry.info()).rows, 20_000, 'buffered records were written once attached')
})

test('configure validates and the capture mode applies to new records', async () => {
  const { t } = await make()
  assert.throws(() => t.configure({ captureContent: 'tudo' }))
  assert.throws(() => t.configure({ retentionDays: 0 }))
  t.configure({ captureContent: 'none' })
  t.event('x', { attrs: { input: 'segredo do cliente' } })
  await t.flush()
  const [row] = await t.query({ name: 'x' })
  assert.match(row.attrs.input, /omitted/)
})

test('subscribers get sanitized records; a throwing one does not break emit', async () => {
  const { t } = await make()
  const seen = []
  t.subscribe(() => { throw new Error('boom') })
  t.subscribe(r => seen.push(r))
  t.event('y', { attrs: { token: 'abc' } })
  assert.equal(seen[0].attrs.token, '[redacted]')
  const lines = []
  const s = new Telemetry({ config: { stdout: true, write: l => lines.push(l) } })
  s.log('error', 'falhou', { tenantId: 'T' })
  assert.equal(JSON.parse(lines[0]).level, 'error')
})

test('observability plugin: monitors, Datadog and OTLP mapping, webhook signature', () => {
  const [rule] = normalizeMonitors([{ name: 'erro', metric: 'error_rate', threshold: 0.2, min_count: 5 }, { metric: 'x' }])
  assert.equal(evaluateMonitor(rule, { turns: 4, turnErrors: 4 }).state, 'unknown', 'too little traffic to judge')
  assert.equal(evaluateMonitor(rule, { turns: 10, turnErrors: 3 }).state, 'breach')
  assert.equal(evaluateMonitor(rule, { turns: 10, turnErrors: 1 }).state, 'ok')
  const rec = { ts: 1_700_000_000_000, kind: 'span', name: 'llm.call', level: 'warn', status: 'error', traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), parentId: 'c'.repeat(16), tenantId: 'T', model: 'flash', durationMs: 12.5, attrs: { inputTokens: 3 } }
  const dd = toDatadog(rec, { service: 'ap', env: 'prod', tenants: new Map([['T', 'loja']]), host: 'h' })
  assert.equal(dd.status, 'warning')
  assert.match(dd.ddtags, /tenant:loja/)
  assert.equal(dd.duration, 12_500_000)
  const { traces, logs } = toOtlp([rec, { ...rec, kind: 'log', message: 'oi', spanId: null }], { service: 'ap', env: 'prod' })
  const span = traces.resourceSpans[0].scopeSpans[0].spans[0]
  assert.equal(span.startTimeUnixNano, '1700000000000000000')
  assert.equal(span.endTimeUnixNano, '1700000000012500000')
  assert.equal(span.parentSpanId, 'c'.repeat(16))
  assert.equal(logs.resourceLogs[0].scopeLogs[0].logRecords[0].body.stringValue, 'oi')
  assert.match(signBody('s', '{}'), /^sha256=[0-9a-f]{64}$/)
})

test('PRESS_AUTH_DISABLED: only on a loopback-bound, non-production server', async () => {
  const { authDisabledFromEnv } = await import('../packages/core/src/http.js')
  assert.equal(authDisabledFromEnv({}), false)
  assert.equal(authDisabledFromEnv({ PRESS_AUTH_DISABLED: '1' }), true, 'default host is 127.0.0.1')
  assert.equal(authDisabledFromEnv({ PRESS_AUTH_DISABLED: '1', PRESS_HOST: '0.0.0.0' }), false)
  assert.equal(authDisabledFromEnv({ PRESS_AUTH_DISABLED: '1', PRESS_HOST: '192.168.0.10' }), false)
  assert.equal(authDisabledFromEnv({ PRESS_AUTH_DISABLED: '1', NODE_ENV: 'production' }), false)
  assert.equal(authDisabledFromEnv({ PRESS_AUTH_DISABLED: 'true' }), false, 'only the exact value 1 turns it on')
})
