import { test } from 'node:test'
import assert from 'node:assert/strict'
import { satisfies, validRange, requiresProblem } from '../packages/core/src/semver.js'
import { definePressPlugin } from '../packages/core/src/sdk.js'

test('satisfies: comparators', () => {
  assert.ok(satisfies('1.0.0', '>=1.0.0 <2.0.0'))
  assert.ok(satisfies('1.9.9', '>=1.0.0 <2.0.0'))
  assert.ok(!satisfies('2.0.0', '>=1.0.0 <2.0.0'))
  assert.ok(!satisfies('0.9.9', '>=1.0.0'))
  assert.ok(satisfies('1.0.1', '>1.0.0'))
  assert.ok(!satisfies('1.0.0', '>1.0.0'))
  assert.ok(satisfies('1.0.0', '<=1.0.0'))
  assert.ok(satisfies('1.2.3', '=1.2.3'))
  assert.ok(satisfies('1.2.3', '1.2.3'))
  assert.ok(!satisfies('1.2.4', '=1.2.3'))
  assert.ok(satisfies('10.0.0', '>=9.0.0'))
})

test('satisfies: caret', () => {
  assert.ok(satisfies('1.2.0', '^1.2.0'))
  assert.ok(satisfies('1.9.0', '^1.2.0'))
  assert.ok(!satisfies('1.1.9', '^1.2.0'))
  assert.ok(!satisfies('2.0.0', '^1.2.0'))
  assert.ok(satisfies('0.2.5', '^0.2.3'))
  assert.ok(!satisfies('0.3.0', '^0.2.3'))
  assert.ok(satisfies('0.0.3', '^0.0.3'))
  assert.ok(!satisfies('0.0.4', '^0.0.3'))
})

test('malformed input never satisfies', () => {
  for (const r of ['', ' ', '>=1', '1.x', '^1', '>=1.0.0 || ^2.0.0', '~1.0.0', '>= 1.0.0', 'latest', 5, null, undefined, '1.0.0-beta']) {
    assert.equal(validRange(r), false, String(r))
    assert.equal(satisfies('1.0.0', r), false, String(r))
  }
  assert.equal(satisfies('1.0', '^1.0.0'), false)
  assert.equal(satisfies(undefined, '^1.0.0'), false)
})

test('requiresProblem names the plugin and both versions', () => {
  assert.equal(requiresProblem({ id: 'a' }, '1.0.0'), null)
  assert.equal(requiresProblem({ id: 'a', requires: '^1.0.0' }, '1.4.0'), null)
  const msg = requiresProblem({ id: 'a', requires: '>=2.0.0' }, '1.4.0')
  assert.match(msg, /a requires platform >=2\.0\.0, this is 1\.4\.0/)
})

test('definePressPlugin validates requires', () => {
  const base = { id: 'semver_demo', name: 'N', description: 'D', version: '1.0.0' }
  assert.equal(definePressPlugin({ ...base, requires: '^1.0.0' }).pressPlugin.requires, '^1.0.0')
  assert.ok(definePressPlugin(base).pressPlugin)
  assert.throws(() => definePressPlugin({ ...base, requires: '1.x' }), /requires/)
  assert.throws(() => definePressPlugin({ ...base, requires: 3 }), /requires/)
})
