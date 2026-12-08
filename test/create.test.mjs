// The generators: a product and a plugin from this checkout, in a temp folder.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { blueprintProblems, validateSpec } from '../packages/core/src/blueprints.js'
import { loadProduct } from '../packages/core/src/product.js'
import { nodeBin } from '../scripts/runtime.mjs'
import { createPlugin } from '../scripts/create.mjs'

const yaml = createRequire(new URL('../packages/core/package.json', import.meta.url))('js-yaml')
const run = (...args) => spawnSync(process.execPath, ['scripts/create.mjs', ...args], { encoding: 'utf8' })
const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === '.git' ? [] : walk(join(dir, e.name))) : [join(dir, e.name)]))
const tmp = mkdtempSync(join(tmpdir(), 'press-create-'))
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }))

test('create:product writes the identity, a valid starter client and the platform version', () => {
  const dir = join(tmp, 'loja-ia')
  const r = run('product', dir, '--name', 'Loja IA', '--slug', 'loja-ia', '--language', 'en', '--preset', 'all')
  assert.equal(r.status, 0, r.stderr)
  const product = loadProduct(join(dir, 'config/product.yaml'))
  assert.deepEqual({ name: product.name, home: product.home, service: product.service, language: product.language }, { name: 'Loja IA', home: 'loja-ia', service: 'loja-ia', language: 'en' })
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'loja-ia')
  assert.equal(pkg.agentpress.platform, JSON.parse(readFileSync('packages/core/package.json', 'utf8')).version)
  assert.ok(pkg.scripts['create:plugin'] && pkg.scripts['create:product'] && !pkg.scripts.bench)

  const bp = yaml.load(readFileSync(join(dir, 'blueprints/loja-ia.yaml'), 'utf8'))
  assert.equal(bp.format, 1); assert.equal(bp.managed, true); assert.equal(bp.version, 1); assert.equal(bp.slug, 'loja-ia')
  assert.equal(bp.spec.language, 'en'); assert.equal(bp.spec.agents.length, 1)
  assert.deepEqual(blueprintProblems(bp), [])
  assert.deepEqual(validateSpec(bp.spec), [])
  assert.ok(bp.knowledge.length > 0)
  assert.deepEqual(readdirSync(join(dir, 'blueprints/examples')).filter(f => f.endsWith('.yaml')), [])
  assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /loja-ia/)
})

test('create:product ships the coding-agent kit and none of the platform\'s local agent settings', () => {
  const dir = join(tmp, 'loja-ia')
  const agents = readFileSync(join(dir, 'AGENTS.md'), 'utf8')
  assert.match(agents, /blueprints\/loja-ia\.yaml/)
  assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n')
  for (const m of agents.matchAll(/`(\.claude\/[^`]+)`/g)) assert.ok(existsSync(join(dir, m[1])), `AGENTS.md names ${m[1]}`)
  for (const skill of readdirSync(join(dir, '.claude/skills'))) {
    const text = readFileSync(join(dir, '.claude/skills', skill, 'SKILL.md'), 'utf8')
    assert.match(text, new RegExp(`^---\\nname: ${skill}\\ndescription: .{40,1024}\\n`), `${skill}: frontmatter with its folder name and a description`)
  }
  assert.ok(!existsSync(join(dir, '.claude/settings.local.json')), 'local agent settings stay in the platform checkout')
})

test('create:product leaks nothing of AgentPress\'s own content, and no secret or state', () => {
  const dir = join(tmp, 'loja-ia')
  assert.ok(existsSync(join(dir, 'locales')), 'locales are part of the platform')
  for (const gone of ['apps/site', 'scripts/site', 'blueprints/agentpress.yaml', 'brand', 'data', 'logs', 'output', 'node_modules', '.env', 'profiles/press/cordis.yml', 'evals/agentpress.evals.yaml']) assert.ok(!existsSync(join(dir, gone)), gone)
  for (const f of ['apps', 'blueprints', 'config'].flatMap(d => walk(join(dir, d)))) {
    if (/\.(png|jpg|ico|woff2)$/.test(f)) continue
    const text = readFileSync(f, 'utf8')
    assert.doesNotMatch(text, /agentpress|\bAda\b/i, f)
  }
  const all = walk(dir)
  assert.ok(!all.some(f => /(^|\/)\.env(\.|$)/.test(f.slice(dir.length)) && !f.endsWith('.env.example')), 'no .env file')
  assert.ok(!all.some(f => /\/node_modules\/|\/data[^/]*\//.test(f.slice(dir.length))))
  for (const f of all.filter(f => !/\.(png|jpg|ico|docx|woff2|lock)$/.test(f) && !f.includes('/test/'))) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), /\b(?:sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16})\b/, f)
  }
  assert.ok(existsSync(join(dir, 'scripts/create.mjs')) && existsSync(join(dir, 'plugins/_template/index.js')))
})

test('every copied test file imports what exists in the product', () => {
  const dir = join(tmp, 'loja-ia')
  const tests = readdirSync(join(dir, 'test')).filter(f => /\.m?js$/.test(f))
  assert.ok(tests.includes('helpers.mjs') && tests.includes('architecture.test.mjs') && tests.includes('core.test.mjs'))
  assert.ok(!tests.includes('site.test.mjs'), 'site.test.mjs is about the landing site, which a product does not get')
  // A product keeps the tests that protect it.
  for (const t of ['auth', 'security', 'hardening', 'http', 'sdr', 'kanban', 'leads', 'deploy-exclude', 'i18n', 'connections', 'telemetry']) assert.ok(tests.includes(`${t}.test.mjs`), `${t} must ship with every product`)
  for (const f of tests) {
    const src = readFileSync(join(dir, 'test', f), 'utf8')
    for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) assert.ok(existsSync(resolve(dir, 'test', m[1])), `${f} → ${m[1]}`)
    for (const m of src.matchAll(/['"`]((?:apps|blueprints|evals|scripts|docs|config|brand|bench|packages|plugins|profiles|test|data)\/[^'"`\s$\\]*)['"`]/g)) assert.ok(existsSync(join(dir, m[1].replace(/\/$/, ''))), `${f} reads ${m[1]}`)
  }
})

test('create:product refuses what would be a mistake', () => {
  const dir = join(tmp, 'loja-ia')
  assert.match(run('product', dir, '--slug', 'loja-ia').stderr, /não está vazia/)
  assert.match(run('product', join(tmp, 'x'), '--slug', 'Bad Slug').stderr, /slug inválido/)
  assert.match(run('product', join(tmp, 'y'), '--slug', 'ok-slug', '--language', 'fr').stderr, /--language/)
  assert.match(run('product', 'apps/inside', '--slug', 'inside').stderr, /dentro deste repositório/)
  assert.match(run('product', '.', '--slug', 'dot').stderr, /dentro deste repositório/)
  assert.ok(!existsSync('apps/inside'))
  assert.equal(run('product').status, 1)
})

test('create:plugin copies the template under a new id, and the architecture rules still hold', async () => {
  // In the product made above, never in this checkout: other test files copy this checkout's
  // plugins/ while they run, and would pick up a half-written plugin.
  const product = join(tmp, 'loja-ia')
  // The generator of this checkout, pointed at the product (which has no node_modules of its own).
  const make = (id, name) => createPlugin({ id, name, root: product })
  const id = 'fidelidade_ouro'
  const dir = join(product, 'plugins', id)
  assert.equal(make(id, "Fidelidade d'Ouro").id, id)
  const src = readFileSync(join(dir, 'index.js'), 'utf8')
  assert.ok(!src.includes('my_plugin') && !src.includes('Meu plugin'))
  // The plugin imports the SDK, which needs the core's dependencies: borrow this checkout's.
  const deps = join(product, 'packages/core/node_modules')
  if (!existsSync(deps)) symlinkSync(resolve('packages/core/node_modules'), deps, 'dir')
  const def = (await import(pathToFileURL(join(dir, 'index.js')).href)).default.pressPlugin
  assert.equal(def.id, id)
  assert.equal(def.name, "Fidelidade d'Ouro")
  for (const t of def.tools) assert.ok(t.name.startsWith(`${id}_`), t.name)
  assert.throws(() => make(id), /já existe/)
  const arch = spawnSync(nodeBin(), ['--test', 'test/architecture.test.mjs'], { cwd: product, encoding: 'utf8' })
  assert.equal(arch.status, 0, arch.stdout.slice(-1500))
  assert.throws(() => make('Bad-Id'), /id inválido/)
  assert.throws(() => make('_x'), /id inválido/)
  assert.throws(() => make('knowledge'), /já existe|aparece/)
  assert.equal(run('plugin').status, 1, 'the command line refuses a missing id')
  assert.ok(!statSync(join(product, 'plugins')).isFile())
  assert.ok(!existsSync(join('plugins', id)), 'this checkout is untouched')
})
