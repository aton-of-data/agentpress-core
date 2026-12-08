// scripts/check-commits.mjs: the commit rules of CONTRIBUTING.md#commits.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { commitsBetween, MAX_TITLE, messageProblems } from '../scripts/check-commits.mjs'

test('accepts Conventional Commits titles', () => {
  for (const title of ['feat: add the order_status example', 'fix(core): refuse a redirect on egress', 'docs(extending)!: rewrite the channel guide', 'revert: undo the cache change', 'ci(release): publish with provenance']) {
    assert.deepEqual(messageProblems(`${title}\n\nBody.`), [], title)
  }
})

test('refuses titles that are not Conventional Commits', () => {
  for (const title of ['Update README', 'feat add thing', 'feat(): x', 'Feat: x', 'feat:x', 'feat: ', 'wip: x', 'feat: ends with a period.', 'fixup! feat: x', `feat: ${'x'.repeat(MAX_TITLE)}`]) {
    assert.ok(messageProblems(title).length > 0, title)
  }
})

test('refuses a Co-authored-by trailer in any case, and keeps quoting in prose legal', () => {
  assert.ok(messageProblems('fix: x\n\nCo-Authored-By: A <a@example.com>').length)
  assert.ok(messageProblems('fix: x\n\nco-authored-by: A <a@example.com>').length)
  assert.deepEqual(messageProblems('fix: x\n\nThe check refuses a trailer called Co-authored-by in the body text.'), [])
})

test('requires a Signed-off-by trailer only when asked', () => {
  const signed = 'fix: x\n\nBody.\n\nSigned-off-by: Ada Lovelace <ada@example.com>'
  assert.deepEqual(messageProblems(signed, { requireSignoff: true }), [])
  assert.deepEqual(messageProblems('fix: x\n\nBody.'), [])
  for (const m of ['fix: x\n\nBody.', 'fix: x\n\nSigned-off-by: nobody', 'fix: x\n\nsigned-off-by: A <a@example.com>', 'fix: x\n\n  Signed-off-by: A <a@example.com>']) {
    assert.equal(messageProblems(m, { requireSignoff: true }).length, 1, m)
  }
})

test('reads a real range, skips merges and refuses what is not a SHA', () => {
  const dir = mkdtempSync(join(tmpdir(), 'commits-'))
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' })
  try {
    git('init', '-q', '-b', 'main')
    let n = 0
    const commit = msg => { const f = `f${n++}`; writeFileSync(join(dir, f), msg); git('add', f); git('commit', '-q', '-m', msg) }
    commit('chore: base')
    const base = git('rev-parse', 'HEAD').trim()
    git('checkout', '-q', '-b', 'topic')
    commit('feat: good one')
    commit('bad title')
    git('checkout', '-q', 'main')
    commit('chore: on main')
    git('merge', '-q', '--no-ff', '-m', 'Merge topic', 'topic')
    const head = git('rev-parse', 'HEAD').trim()
    const range = commitsBetween(base, head, (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }))
    assert.deepEqual(range.map(c => c.message.trim()).sort(), ['bad title', 'chore: on main', 'feat: good one'])
    assert.ok(range.every(c => !c.message.startsWith('Merge')))
    const cli = (...a) => { try { execFileSync(process.execPath, [resolve('scripts/check-commits.mjs'), ...a], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_DIR: join(dir, '.git') } }); return 0 } catch (e) { return e.status } }
    assert.equal(cli(base, head), 1)
    assert.equal(cli('--require-signoff', base, head), 1)
    assert.equal(cli('--help', 'x'), 2)
    assert.equal(cli('--message', 'feat: fine'), 0)
    assert.equal(cli('--message', 'Update things'), 1)
    git('checkout', '-q', '-b', 'signed', base)
    writeFileSync(join(dir, 'signed'), 's'); git('add', 'signed'); git('commit', '-q', '-s', '-m', 'feat: signed')
    const signedHead = git('rev-parse', 'HEAD').trim()
    assert.equal(cli(base, signedHead), 0)
    assert.equal(cli('--require-signoff', base, signedHead), 0)
    assert.throws(() => commitsBetween('main; rm -rf /', head), /SHAs/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
