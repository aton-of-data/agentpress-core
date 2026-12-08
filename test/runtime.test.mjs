// scripts/runtime.mjs and its inlined twin in cli/lib/doctor.mjs, on Node.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BUN_MIN, bunOk, compareVersions, isBun, nodeBin, runtimeName, serverRuntime } from '../scripts/runtime.mjs'
import * as cliRuntime from '../cli/lib/doctor.mjs'

test('on Node the runtime is node and nodeBin is process.execPath', { skip: isBun }, () => {
  assert.equal(isBun, false)
  assert.equal(runtimeName, 'node')
  assert.equal(nodeBin(), process.execPath)
})

test('nodeBin on Bun uses PRESS_NODE_BIN, then node', () => {
  assert.equal(nodeBin({ isBun: true, execPath: '/bin/bun', env: {} }), 'node')
  assert.equal(nodeBin({ isBun: true, execPath: '/bin/bun', env: { PRESS_NODE_BIN: '/opt/node' } }), '/opt/node')
  assert.equal(nodeBin({ isBun: false, execPath: '/n/node', env: { PRESS_NODE_BIN: '/opt/node' } }), '/n/node')
})

test('versions compare numerically', () => {
  assert.ok(compareVersions('1.10.0', '1.9.2') > 0)
  assert.equal(compareVersions('1.2', '1.2.0'), 0)
  assert.ok(compareVersions('1.1.9', '1.2.0') < 0)
  assert.equal(bunOk(BUN_MIN), true)
  assert.equal(bunOk('1.1.45'), false)
  assert.equal(bunOk('2.0.0'), true)
})

test('serverRuntime reads the flag, then PRESS_RUNTIME; default node', () => {
  assert.equal(serverRuntime([], {}), 'node')
  assert.equal(serverRuntime(['--prod'], {}), 'node')
  assert.equal(serverRuntime([], { PRESS_RUNTIME: 'bun' }), 'bun')
  assert.equal(serverRuntime(['--runtime=bun'], {}), 'bun')
  assert.equal(serverRuntime(['--runtime=node'], { PRESS_RUNTIME: 'bun' }), 'node')
  assert.equal(serverRuntime([], { PRESS_RUNTIME: 'deno' }), 'node')
})

test('the CLI copy agrees with scripts/runtime.mjs', () => {
  assert.equal(cliRuntime.BUN_MIN, BUN_MIN)
  assert.equal(cliRuntime.nodeBin(), nodeBin())
  assert.equal(cliRuntime.nodeBin({ bun: true, execPath: '/b', env: { PRESS_NODE_BIN: '/n' } }), '/n')
  for (const v of ['1.1.45', '1.2.0', '1.2.1', '1.10.0', '2.0.0', '0.9.9']) assert.equal(cliRuntime.bunOk(v), bunOk(v), v)
})
