import test from 'node:test'
import assert from 'node:assert/strict'
import { plainFromPayload, rfc822, templateFor } from '../plugins/meetings/logic.js'

test('the attempt picks the template, and a Gmail message carries both halves', () => {
  assert.equal(templateFor({ emails_sent: 0, thread: { wake: 'first' } }), 'first')
  assert.equal(templateFor({ emails_sent: 1, thread: { wake: 'silence' } }), 'followup')
  assert.equal(templateFor({ emails_sent: 1, thread: { wake: 'reply' } }), 'reply')
  const raw = Buffer.from(rfc822({ from: 'a@b.c', to: 'd@e.f', subject: 'Olá', text: 'ação', html: `<p>${'ç'.repeat(200)}</p>` }), 'base64url').toString()
  assert.match(raw, /multipart\/alternative; boundary="(press_\w+)"/)
  const part = k => Buffer.from(raw.split(`text/${k}; charset=UTF-8`)[1].split('\r\n\r\n')[1].split('--press_')[0], 'base64').toString()
  assert.equal(part('plain'), 'ação')
  assert.equal(part('html'), `<p>${'ç'.repeat(200)}</p>`)
  assert.equal(plainFromPayload({ mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: Buffer.from('oi').toString('base64url') } }] }), 'oi')
})

test('the body of a received e-mail is read in one pass: no markup survives, a hostile body is not quadratic', async () => {
  const { htmlToText } = await import('../plugins/meetings/resend.js')
  assert.equal(htmlToText('<style>p{}</style><p>Oi<br>tudo&nbsp;bem</p><script>x()</script><<b>script>alert(1)</script>').includes('<'), false)
  assert.equal(htmlToText('<div>a</div><script>x</script>b').replace(/\s+/g, ' ').trim(), 'a b')
  const t0 = Date.now()
  const out = htmlToText('<script>'.repeat(40_000) + 'fim')
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`)
  assert.ok(!out.includes('<script'))
})
