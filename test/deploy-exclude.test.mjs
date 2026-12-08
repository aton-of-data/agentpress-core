import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isExcludedFromProd, leakedProdPaths } from '../scripts/vercel/exclude.mjs'

test('production exclusion drops docs and agent files and keeps runtime input', () => {
  assert.equal(isExcludedFromProd('./docs/system.md'.slice(2)), true)
  assert.equal(isExcludedFromProd('README.md'), true)
  assert.equal(isExcludedFromProd('CONTRIBUTING.md'), true)
  assert.equal(isExcludedFromProd('SECURITY.md'), true)
  assert.equal(isExcludedFromProd('.claude/launch.json'), true)
  assert.equal(isExcludedFromProd('.cursor/rules/x.md'), true)
  assert.equal(isExcludedFromProd('.agents/skills/SKILL.md'), true)
  assert.equal(isExcludedFromProd('AGENTS.md'), true)
  assert.equal(isExcludedFromProd('CLAUDE.md'), true)
  assert.equal(isExcludedFromProd('.cursorrules'), true)
  assert.equal(isExcludedFromProd('prompts/create-plugin.md'), true, 'the prompts for coding agents are Markdown')
  assert.equal(isExcludedFromProd('examples/plugins/order_status/README.md'), true)
  assert.equal(isExcludedFromProd('.github/PULL_REQUEST_TEMPLATE.md'), true)
  assert.equal(isExcludedFromProd('node_modules/pg/README.md'), true)
  assert.equal(isExcludedFromProd('./plugins/knowledge/README.md'.slice(2)), true)

  assert.equal(isExcludedFromProd('packages/core/src/http.js'), false)
  assert.equal(isExcludedFromProd('./blueprints/acme.yaml'.slice(2)), false)
  assert.equal(isExcludedFromProd('./evals/acme.evals.yaml'.slice(2)), false)
  assert.equal(isExcludedFromProd('./apps/any/llms.txt'.slice(2)), false)
  assert.equal(isExcludedFromProd('./plugins/knowledge/index.js'.slice(2)), false)
  assert.equal(isExcludedFromProd('node_modules/pg/lib/query.js'), false)
  assert.equal(isExcludedFromProd('config/providers.yaml'), false)
  // ee/ (the Enterprise plugins) is code and ships; its Markdown still does not.
  assert.equal(isExcludedFromProd('ee/sso_oidc/index.js'), false)
  assert.equal(isExcludedFromProd('ee/sso_oidc/oidc.js'), false)
  assert.equal(isExcludedFromProd('ee/LICENSE'), false)
  assert.equal(isExcludedFromProd('ee/sso_oidc/README.md'), true)

  const dir = mkdtempSync(join(tmpdir(), 'press-exclude-'))
  try {
    mkdirSync(join(dir, 'docs'))
    writeFileSync(join(dir, 'docs', 'system.md'), '# x\n')
    writeFileSync(join(dir, 'README.md'), '# x\n')
    mkdirSync(join(dir, '.claude'))
    writeFileSync(join(dir, '.claude', 'launch.json'), '{}\n')
    writeFileSync(join(dir, 'ok.js'), '')
    const bad = leakedProdPaths(dir)
    assert.ok(bad.includes('docs'))
    assert.ok(bad.includes('README.md'))
    assert.ok(bad.includes('.claude'))
    assert.equal(bad.includes('ok.js'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the Vercel build and upload both refuse docs and agent files', () => {
  const lines = new Set(readFileSync('.vercelignore', 'utf8').split('\n').map(l => l.trim()))
  for (const line of ['docs', '*.md', '.claude', '.cursor', '.agents', '.codex']) {
    assert.ok(lines.has(line), `.vercelignore is missing ${line}`)
  }
  const build = readFileSync('scripts/vercel/build.mjs', 'utf8')
  assert.match(build, /isExcludedFromProd/)
  assert.match(build, /leakedProdPaths/)
  assert.match(build, /evals\.yaml/)
})
