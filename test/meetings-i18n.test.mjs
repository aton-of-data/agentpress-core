// Languages on every surface: the public catalog, errors by header, the visitor side in the CLIENT's
// language, e-mail, the booking page, and the Studio templates. The Studio DOM translator itself
// (MutationObserver, TreeWalker) needs a browser: only its pure parts run here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { translator } from '../packages/core/src/i18n.js'
import { agendaPage } from '../plugins/meetings/agenda.js'

const en = translator('en')
const es = translator('es')
const text = file => readFileSync(file, 'utf8')

test('the booking page speaks the client\'s language and keeps its name and times', () => {
  const slots = [{ id: 's1', start: '2026-12-07T12:00:00Z', end: '2026-12-07T12:30:00Z' }]
  const page = language => agendaPage({ spec: { name: 'Loja', language, theme: { title: 'Loja' } }, settings: { timezone: 'America/Sao_Paulo' }, slots })
  assert.match(page('pt-BR'), /Escolha o melhor horário/)
  const e = page('en')
  assert.match(e, new RegExp(en('Escolha o melhor horário')))
  assert.match(e, /<html lang="en"/)
  assert.doesNotMatch(e, /Escolha o melhor/)
  assert.match(e, /Monday|December/, 'dates follow the language too')
  assert.match(page('es'), new RegExp(es('Escolha o melhor horário')))
  assert.match(agendaPage({ spec: { language: 'en' }, title: 'Texto do cliente', text: 'Outro' }), /Texto do cliente/)
})

test('plugins: default visitor messages translate, the client\'s own do not', async () => {
  const hours = (await import('../plugins/business_hours/index.js')).default.pressPlugin
  const handoff = (await import('../plugins/human_handoff/index.js')).default.pressPlugin
  const greeting = (await import('../plugins/greeting/index.js')).default.pressPlugin
  const defaults = def => Object.fromEntries((def.settings ?? []).map(f => [f.key, f.default]))
  const ctx = (def, language, over = {}) => ({ t: translator(language), settings: { ...defaults(def), ...over }, spec: { language, theme: { welcome: 'Olá!', starters: ['Preços'] } } })
  const closed = { auto_reply_closed: true, open_hour: 0, close_hour: 0 }
  assert.equal(hours.hooks.inbound('oi', ctx(hours, 'pt-BR', closed)).reply, defaults(hours).closed_message)
  const reply = hours.hooks.inbound('oi', ctx(hours, 'en', closed)).reply
  assert.equal(reply, en(defaults(hours).closed_message))
  assert.notEqual(reply, defaults(hours).closed_message)
  assert.equal(hours.hooks.inbound('oi', ctx(hours, 'en', { ...closed, closed_message: 'Volto já' })).reply, 'Volto já')
  const tool = handoff.tools[0]
  const sent = { press: { handoff() {} } }
  assert.equal((await tool.execute({ summary: 'x' }, { ...ctx(handoff, 'es'), ...sent })).tell_customer, es(defaults(handoff).message))
  assert.equal((await tool.execute({ summary: 'x' }, { ...ctx(handoff, 'es', { message: 'Já passei!' }), ...sent })).tell_customer, 'Já passei!')
  const hi = greeting.hooks.inbound('oi', ctx(greeting, 'en')).reply
  assert.ok(hi.includes(en('Posso ajudar com:')) && hi.startsWith('Olá!') && hi.includes('• Preços'), hi)
})
