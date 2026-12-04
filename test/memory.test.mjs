import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import { TurnRuntime } from '../packages/core/src/runtime.js'
import {
  conversationInactive,
  formatMemoryBlock,
  planFreshSessionPrompt,
  summarizeSection,
} from '../packages/core/src/memory.js'
import { fakeCtx, testStore } from './helpers.mjs'

const published = async (s, slug) => {
  const t = await s.createTenant({ slug, name: slug, spec: { name: slug, agents: [{ slug: 'a', name: 'A', instructions: 'ok' }] } })
  await s.publish(t.id, { by: 'test' })
  return s.getTenant(t.id)
}

test('summarizeSection clips long exchanges and avoids markdown dump', () => {
  const long = 'x'.repeat(500)
  const summary = summarizeSection([
    { role: 'user', text: long },
    { role: 'assistant', text: 'resposta ' + 'y'.repeat(400) },
  ])
  assert.ok(summary.length <= 360)
  assert.match(summary, /Pediu:/)
  assert.match(summary, /Ficou:/)
  assert.doesNotMatch(summary, /#{1,6}\s/)
})

test('summary keeps the opening ask, the latest ask and a contact', () => {
  const summary = summarizeSection([
    { role: 'user', text: 'quero um piloto no WhatsApp' },
    { role: 'assistant', text: 'pode ser' },
    { role: 'user', text: 'sem time técnico' },
    { role: 'user', text: 'meu nome é Ana, ana@empresa.com' },
    { role: 'assistant', text: 'anotei o contato da Ana' },
  ])
  assert.match(summary, /piloto no WhatsApp/)
  assert.match(summary, /ana@empresa.com/)
  assert.match(summary, /anotei o contato/)
  assert.doesNotMatch(summary, /sem time técnico/)
})

test('short gap keeps open tail; inactive uses memory only', () => {
  const msgs = [
    { id: 1, role: 'user', text: 'oi', created_at: '2025-01-01 10:00:00' },
    { id: 2, role: 'assistant', text: 'olá', created_at: '2025-01-01 10:00:05' },
    { id: 3, role: 'user', text: 'de novo', created_at: '2025-01-01 10:01:00' },
  ]
  const active = planFreshSessionPrompt({
    message: 'de novo',
    allMessages: msgs,
    sections: [],
    idleMs: 15 * 60_000,
    historyTurns: 2,
  })
  assert.match(active.prompt, /\[Seção atual\]/)
  assert.doesNotMatch(active.prompt, /\[Memória\]/)

  const idleMsgs = [
    ...msgs.slice(0, 2),
    { id: 3, role: 'user', text: 'voltei', created_at: '2025-01-01 11:00:00' },
  ]
  const idle = planFreshSessionPrompt({
    message: 'voltei',
    allMessages: idleMsgs,
    sections: [],
    idleMs: 15 * 60_000,
    historyTurns: 2,
  })
  assert.ok(idle.newSection)
  assert.match(idle.prompt, /\[Memória\]/)
  assert.doesNotMatch(idle.prompt, /\[Seção atual\]/)
  assert.doesNotMatch(idle.prompt, /TRANSCRETO_UNICO_12345/)
})

test('formatMemoryBlock caps several sections', () => {
  const sections = Array.from({ length: 8 }, (_, i) => ({ summary: `${'s'.repeat(200)}-${i}` }))
  const block = formatMemoryBlock(sections)
  assert.ok(block.length <= 900)
  const lines = block.split('\n')
  assert.equal(lines.length, 4)
  assert.match(lines[0], /-4$/)
  assert.match(lines[3], /-7$/)
})

test('formatMemoryBlock keeps an older contact when the recent window would drop it', () => {
  const sections = [
    { summary: 'Pediu: piloto. Contato: ana@empresa.com. Ficou: anotei.' },
    ...Array.from({ length: 4 }, (_, i) => ({ summary: `Pediu: assunto ${i}` })),
  ]
  const block = formatMemoryBlock(sections)
  assert.match(block, /ana@empresa.com/)
  assert.match(block, /assunto 3/)
  assert.ok(block.length <= 900)
})

test('listMessagesAfter keeps the opening message when the open section exceeds the cap', async t0 => {
  const { store: s, close } = await testStore()
  t0.after(close)
  const t = await published(s, 'mem-window')
  const c = await s.getOrCreateConversation(t.id, 'web', 'u')
  await s.addMessage(t.id, c.id, 'user', 'fechado')
  const closedId = (await s.listMessages(t.id, c.id)).at(-1).id
  await s.addMemorySection(t.id, c.id, { summary: 'já fechado', untilMessageId: closedId })
  await s.addMessage(t.id, c.id, 'user', 'ABERTURA_UNICA contato ana@empresa.com')
  for (let i = 0; i < 6; i++) await s.addMessage(t.id, c.id, 'user', `meio ${i}`)
  await s.addMessage(t.id, c.id, 'user', 'ULTIMA_UNICA')
  const rows = await s.listMessagesAfter(t.id, c.id, closedId, 4)
  assert.ok(rows.every(r => r.id > closedId))
  assert.match(rows[0].text, /ABERTURA_UNICA/)
  assert.match(rows.at(-1).text, /ULTIMA_UNICA/)
  assert.ok(rows.length <= 5)
})

test('empty prior needs no memory prefix', () => {
  const { prompt } = planFreshSessionPrompt({
    message: 'primeira',
    allMessages: [{ id: 1, role: 'user', text: 'primeira', created_at: '2025-01-01 10:00:00' }],
    sections: [],
    idleMs: 60_000,
    historyTurns: 2,
  })
  assert.equal(prompt, 'primeira')
})

test('memory section round-trip', async t0 => {
  const { store: s, close } = await testStore()
  t0.after(close)
  const t = await published(s, 'mem')
  const c = await s.getOrCreateConversation(t.id, 'web', 'u')
  await s.addMessage(t.id, c.id, 'user', 'a')
  const rows = await s.listMessages(t.id, c.id)
  await s.addMemorySection(t.id, c.id, { summary: 'Pediu: a. Ficou: b.', untilMessageId: rows[0].id })
  const got = await s.listMemorySections(t.id, c.id)
  assert.equal(got.length, 1)
  assert.equal(got[0].summary, 'Pediu: a. Ficou: b.')
  assert.equal(got[0].untilMessageId, rows[0].id)
})

test('fresh session after idle uses synthesis not raw transcript', async t0 => {
  const ctx = fakeCtx()
  const { store, close } = await testStore()
  t0.after(close)
  const reg = new PluginRegistry(ctx, store, { binding: () => undefined })
  const idleMs = 15 * 60_000
  const rt = new TurnRuntime(ctx, store, reg, { llmMode: 'offline', idleMs, historyTurns: 2 })
  const t = await published(store, 'rt-mem')
  const conv = await store.getOrCreateConversation(t.id, 'web', 'visitor-idle')

  const marker = `TRANSCRETO_UNICO_12345 ${'z'.repeat(400)}`
  await store.addMessage(t.id, conv.id, 'user', 'pergunta antiga')
  await store.pool.query('UPDATE press_messages SET created_at = $1 WHERE conversation_id = $2', ['2020-06-01 12:00:00', conv.id])
  await store.addMessage(t.id, conv.id, 'assistant', marker)
  const lastId = (await store.pool.query('SELECT max(id) AS id FROM press_messages WHERE conversation_id = $1', [conv.id])).rows[0].id
  await store.pool.query('UPDATE press_messages SET created_at = $1 WHERE id = $2', ['2020-06-01 12:05:00', lastId])

  let captured
  rt.sessionFor = async () => ({
    fresh: true,
    entry: {
      sessionId: 'test-s', model: 'offline', tools: new Set(), systemPrompt: '', routeInfo: {},
      agent: {}, maxSteps: 4, steps: 0, run: {},
    },
  })
  rt.drive = async (entry, prompt) => {
    captured = prompt
    return {
      status: 'completed',
      text: 'ok',
      sessionId: entry.sessionId,
      model: entry.model,
      tools: [],
    }
  }

  const out = await rt.runTurn({ tenant: t, channel: 'web', externalId: 'visitor-idle', text: 'voltei agora' })
  assert.equal(out.status, 'completed')
  assert.match(captured, /\[Memória\]/)
  assert.doesNotMatch(captured, /z{100}/)
  assert.ok(captured.length < marker.length)
  const sections = await store.listMemorySections(t.id, conv.id)
  assert.equal(sections.length, 1)
})

test('conversationInactive uses UTC timestamps', () => {
  const msgs = [
    { created_at: '2025-01-01 10:00:00' },
    { created_at: '2025-01-01 10:20:00' },
  ]
  assert.ok(conversationInactive(msgs, 15 * 60_000))
  assert.ok(!conversationInactive(msgs, 30 * 60_000))
})