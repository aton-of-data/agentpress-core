
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifySignature } from '../plugins/channel_whatsapp/index.js'

test('WhatsApp: no app secret means no valid signature', () => {
  assert.equal(verifySignature('', Buffer.from('{}'), 'sha256=x'), false)
})
