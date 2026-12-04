import test from 'node:test'
import assert from 'node:assert/strict'
import { validateSpec } from '../packages/core/src/blueprints.js'
import { EMAIL_TEMPLATES, emailPalette, renderEmail, sampleEmail } from '../packages/core/src/email.js'

const client = (theme = {}, extra = {}) => ({ slug: 'acme', publicUrl: 'https://p.example', spec: { name: 'Acme', theme, ...extra } })

test('every template renders with the theme, in html and text', () => {
  const theme = { title: 'Acme Bot', mode: 'dark', accent: '#6366f1', background: '#0b0d14', surface: '#131726', text: '#e6e8f0', logo_url: '/logo.png' }
  for (const id of Object.keys(EMAIL_TEMPLATES)) {
    const { html, text } = renderEmail(client(theme), id, sampleEmail(id))
    for (const s of ['#6366f1', '#0b0d14', '#131726', 'https://p.example/logo.png', 'Acme Bot', EMAIL_TEMPLATES[id].heading]) assert.ok(html.includes(s), `${id}: ${s}`)
    assert.ok(text.includes(EMAIL_TEMPLATES[id].closing))
    assert.ok(!/undefined|null|NaN/.test(html + text), id)
  }
})

test('texts can be replaced, placeholders are filled once, and the look can be turned off', () => {
  const theme = { email: { signature: 'Time {empresa}', footer: 'R1', templates: { invite: { heading: '{empresa}: {horario}', closing: 'Até lá' } } } }
  const { html, text } = renderEmail(client(theme), 'invite', { when: 'seg 9h {empresa}' })
  for (const s of ['Acme: seg 9h {empresa}', 'Até lá', 'Time Acme', 'R1']) assert.ok(html.includes(s) && text.includes(s), s)
  const off = renderEmail(client({ email: { enabled: false } }), 'booking', sampleEmail('booking'))
  assert.equal(off.html, undefined)
  assert.match(off.text, /Escolher horário: https:/)
})

test('content cannot inject markup, scripts or other link schemes', () => {
  const bad = renderEmail(client(), 'reply', { intro: 'x', cta: { label: 'y', url: 'javascript:1' }, material: { title: 'm', url: 'data:x' } })
  assert.ok(!/javascript|data:x/.test(bad.html + bad.text))
  const evil = '<img src=x onerror=1>"\''
  const { html } = renderEmail(client({ title: evil, accent: 'red;x', font_family: `a';}${evil}`, logo_url: 'javascript:1' }), 'owner', { when: evil, details: evil, link: 'javascript:alert(1)' })
  assert.ok(!html.includes('<img') && !html.includes('href="javascript') && !html.includes('red;x'))
  const mail = renderEmail(client(), 'first', { intro: evil, slots: [{ label: 'a&body=x"' }], replyTo: 'card-1@r.com', subject: 'S&cc=z@z.z' }).html
  assert.ok(mail.includes('mailto:card-1@r.com?subject=Re%3A%20S%26cc%3Dz%40z.z&amp;body=Pode%20ser%20a%26body%3Dx%22.'))
})

test('colours stay readable, and an SVG logo becomes the initial', () => {
  const p = emailPalette({ mode: 'dark', background: '#f7f7f8', text: '#16181d', accent: '#ffee00' })
  assert.deepEqual([p.bg, p.text, p.onAccent], ['#0f1115', '#eceef2', '#111318'])
  assert.ok(!renderEmail(client({ logo_url: 'https://a.b/l.svg?v=1' }), 'first', {}).html.includes('<img'))
})

test('theme.email is validated', () => {
  const spec = email => ({ name: 'A', agents: [{ slug: 'a', name: 'A', description: 'x', instructions: 'x' }], theme: { email } })
  const ok = validateSpec(spec({ signature: 'x', logo_url: '/l.png', templates: { first: { heading: 'Oi' } } }))
  assert.deepEqual(ok.filter(x => x.includes('email')), [])
  for (const bad of [null, 'x', { logo_url: 'http://a.b' }, { logo_url: '//a.b' }, { footer: 1 }, { enabled: 'no' }, { templates: { toString: {} } }, { templates: { first: { heading: 'x'.repeat(121) } } }]) {
    assert.ok(validateSpec(spec(bad)).some(x => x.includes('email')), JSON.stringify(bad))
  }
})
