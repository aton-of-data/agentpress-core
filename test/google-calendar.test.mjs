// One-click plugin connections: state, OAuth exchange, storage, refresh, disconnect.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { definePressPlugin } from '../packages/core/src/sdk.js'
import googleCalendar from '../plugins/google_calendar/index.js'

const connection = {
  label: 'Acme', provider: 'acme', authorizeUrl: 'https://acme.test/auth', tokenUrl: 'https://acme.test/token', revokeUrl: 'https://acme.test/revoke',
  scopes: ['read'], account: async () => 'ana@acme.test',
}

test('a malformed connection fails at load', () => {
  const load = patch => () => definePressPlugin({ id: 'bad', name: 'x', description: 'x', version: '1', connection: { ...connection, ...patch } })
  assert.throws(load({ tokenUrl: 'http://acme.test/token' }), /https/)
  assert.throws(load({ scopes: [] }), /scope/)
  assert.ok(googleCalendar.pressPlugin.connection.scopes.every(s => !s.includes('gmail')))
})
