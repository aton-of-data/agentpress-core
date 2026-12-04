// The director plugin: closed plays as data, answer contracts as data, no regex from settings.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { enforceContracts, rewritePhrases, stripOpening } from '../plugins/director/logic.js'

test('contracts do nothing without settings, and ignore malformed ones', () => {
  assert.equal(enforceContracts('a@b.co Instagram', 'Claro, tudo certo por aqui.'), 'Claro, tudo certo por aqui.')
  const junk = { openings: 'claro', rewrites: [null, { from: 1 }, { from: 'a' }], contact_line: 'x', promise: { when: 'instagram', add: 9, present: 4 } }
  assert.equal(enforceContracts('a@b.co Instagram', 'Claro, tudo certo por aqui.', junk), 'Claro, tudo certo por aqui.')
  assert.equal(stripOpening('Claro, tudo certo por aqui hoje.', [{}, 4, '*', '']), 'Claro, tudo certo por aqui hoje.')
  assert.equal(rewritePhrases('a b c', [{ from: 'b', to: 'x'.repeat(500) }]), 'a b c')
  const bomb = Array.from({ length: 5000 }, (_, i) => ({ from: `w${i}`, to: 'z' }))
  assert.equal(rewritePhrases('w1 w4000', bomb), 'z w4000')
  assert.equal(enforceContracts('Instagram', 'Dá, vai.', { promise: { when: ['instagram'], add: 'Feito.', present: [{ before: ['(a+)+$'], after: ['x'], within: 'NaN' }, { any: '.*' }] } }), 'Dá, vai. Feito.')
})
