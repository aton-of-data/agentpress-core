// The CLI (cli/): every command, the refusals, doctor on a fake machine, and the real thing end to end:
// npm pack -> extract -> `new` from the tarball -> same files as from the repository, and it runs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { PLUGIN_DEPS, PRESETS, pluginSet } from '../scripts/create.mjs'
import { doctor } from '../cli/lib/doctor.mjs'
import { COMMANDS } from '../cli/lib/cli.mjs'
import { hashFolder, readManifest } from '../cli/lib/ops.mjs'
import { nodeBin } from '../scripts/runtime.mjs'

const REPO = resolve('.')
const BIN = join(REPO, 'cli/bin/agentpress.mjs')
const TEST_DB = process.env.TEST_DATABASE_URL || 'postgresql://press:press@localhost:5432/press_test'
const tmp = mkdtempSync(join(tmpdir(), 'press-cli-'))
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }))
let n = 0
const fresh = () => join(tmp, `d${n++}`)
const cli = (args, { cwd = tmp, env = {}, bin = BIN } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', stdin: 'ignore', env: { ...process.env, NO_COLOR: '1', ...env } })
// node_modules is a symlink in a linked product (link below): never walk into it.
const files = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile() && !String(e.parentPath).split('/').some(p => p === '.git' || p === 'node_modules')).map(e => relative(dir, join(e.parentPath, e.name))).sort()
const digest = (dir, list) => list.map(f => `${f} ${createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')}`)
/** What a product needs from node_modules, without installing anything. */
const link = dir => {
  symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'))
  mkdirSync(join(dir, 'packages/core'), { recursive: true })
  if (!existsSync(join(dir, 'packages/core/node_modules'))) symlinkSync(join(REPO, 'packages/core/node_modules'), join(dir, 'packages/core/node_modules'))
}
const slugOf = d => d.split('/').pop().toLowerCase().replace(/[^a-z0-9]+/g, '-')
const make = (...extra) => { const d = fresh(); const r = cli(['new', d, '--yes', '--no-install', '--no-git', ...extra]); assert.equal(r.status, 0, r.stderr + r.stdout); return d }

test('version, help and the unknown: exit 2 with a suggestion', () => {
  const pkg = JSON.parse(readFileSync('cli/package.json', 'utf8'))
  assert.equal(cli(['--version']).stdout.trim(), pkg.version)
  assert.equal(pkg.version, JSON.parse(readFileSync('packages/core/package.json', 'utf8')).version)
  const h = cli(['help'])
  assert.equal(h.status, 0)
  for (const c of ['new', 'plugin', 'add', 'blueprint', 'eval', 'check', 'license', 'db', 'upgrade', 'completion', 'doctor', 'dev', 'start', 'info', 'help']) assert.match(h.stdout, new RegExp(`^  ${c}\\s`, 'm'), c)
  assert.match(cli(['help', 'new']).stdout, /--preset/)
  assert.match(cli(['new', '--help']).stdout, /--timezone/)
  const bad = cli(['chek'])
  assert.equal(bad.status, 2); assert.match(bad.stderr, /Unknown command "chek"/); assert.match(bad.stderr, /Did you mean "check"/)
  const flag = cli(['new', 'x', '--langauge', 'en'])
  assert.equal(flag.status, 2); assert.match(flag.stderr, /Did you mean --language/)
  assert.equal(cli(['help', 'nope']).status, 2)
  assert.equal(cli(['--nope']).status, 2)
  assert.doesNotMatch(cli(['help'], { env: { FORCE_COLOR: '1', NO_COLOR: '1' } }).stdout, /\x1b\[/)
  assert.match(cli(['help'], { env: { NO_COLOR: '', FORCE_COLOR: '1' } }).stdout, /\x1b\[/)
  assert.doesNotMatch(cli(['help']).stdout, /\x1b\[/, 'no colour when not a TTY')
})

test('new: non-interactive generation, .env without any key, git init', () => {
  const d = fresh()
  const r = cli(['new', d, '--name', 'Loja IA', '--slug', 'loja-ia', '--language', 'es', '--provider', 'openai', '--timezone', 'America/Sao_Paulo', '--no-install'])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /OPENAI_API_KEY=/)
  assert.ok(existsSync(join(d, '.git')), 'git init by default')
  assert.ok(existsSync(join(d, 'blueprints/loja-ia.yaml')))
  const product = readFileSync(join(d, 'config/product.yaml'), 'utf8')
  assert.match(product, /^name: "Loja IA"/m); assert.match(product, /^language: es/m); assert.match(product, /^timezone: America\/Sao_Paulo/m)
  const env = readFileSync(join(d, '.env'), 'utf8')
  assert.match(env, /^OPENAI_API_KEY=$/m)
  assert.match(env, /^DATABASE_URL=postgresql:\/\/press:press@localhost:5432\/press$/m)
  assert.doesNotMatch(env, /^[A-Z_]*(KEY|TOKEN|PASSWORD)=\S/m, 'no secret value')
  assert.equal(env.split('\n').filter(l => /^[A-Z_]*API_KEY=/.test(l)).length, 1, 'only the chosen provider is active')
  assert.equal(statSync(join(d, '.env')).mode & 0o077, 0, '.env is private')
  assert.ok(!readFileSync(join(d, '.gitignore'), 'utf8').split('\n').every(l => l !== '.env'), '.env is git-ignored')
  assert.equal(JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')).agentpress.preset, 'support')
  // provider none and local
  const none = readFileSync(join(make('--provider', 'none'), '.env'), 'utf8')
  assert.equal(none.split('\n').filter(l => /^[A-Z_]*API_KEY=/.test(l)).length, 0)
  const local = readFileSync(join(make('--provider', 'local'), '.env'), 'utf8')
  assert.match(local, /^LOCAL_LLM_API_KEY=$/m); assert.match(local, /^LOCAL_LLM_BASE_URL=/m)
  // the slug comes from the folder when it is valid
  const s = fresh() + '-My App'
  assert.equal(cli(['new', s, '--yes', '--no-install', '--no-git']).status, 0, 'a folder name is turned into a slug')
  assert.ok(existsSync(join(s, `blueprints/${slugOf(s)}.yaml`)))
  assert.equal(cli(['new', join(tmp, '!!'), '--yes', '--no-install', '--no-git']).status, 2, 'nothing usable in the name: needs --slug')
})

test('new: refusals and validation', () => {
  const d = make()
  const again = cli(['new', d, '--yes', '--no-install', '--no-git'])
  assert.equal(again.status, 1); assert.match(again.stderr, /already exists and is not empty/)
  writeFileSync(join(d, 'marker'), 'x')
  assert.ok(existsSync(join(d, 'marker')), 'nothing was removed')
  const file = join(tmp, 'afile'); writeFileSync(file, 'x')
  assert.equal(cli(['new', file, '--slug', 'ok-slug', '--no-install', '--no-git']).status, 1)
  const expect = (args, re) => { const r = cli(['new', fresh(), '--no-install', '--no-git', ...args]); assert.equal(r.status, 2, r.stderr); assert.match(r.stderr, re) }
  expect(['--slug', 'Bad Slug'], /Invalid slug/)
  expect(['--slug', 'a'], /Invalid slug/)
  expect(['--language', 'fr'], /Invalid language/)
  expect(['--provider', 'cohere'], /Invalid provider/)
  expect(['--preset', 'huge'], /Invalid preset/)
  expect(['--timezone', 'Mars/Base'], /Invalid time zone/)
  expect(['--plugins', 'nope,kanban'], /Unknown plugin: nope/)
  expect(['--package-manager', 'npm'], /pnpm only/)
  expect(['--name', 'x'.repeat(61)], /Invalid name/)
  const nodir = cli(['new', '--yes'])
  assert.equal(nodir.status, 2); assert.match(nodir.stderr, /Missing project folder/)
  assert.equal(cli(['new', join(REPO, 'apps/inside'), '--slug', 'inside', '--no-install', '--no-git']).status, 2)
  assert.ok(!existsSync(join(REPO, 'apps/inside')))
  assert.equal(cli(['new', 'a', 'b', '--yes']).status, 2)
})

test('new: every preset ships exactly its plugins, with dependencies; _template always', () => {
  const ids = dir => readdirSync(join(dir, 'plugins')).sort()
  const min = ids(make('--preset', 'minimal'))
  assert.deepEqual(min, ['_template', ...PRESETS.minimal].sort())
  assert.deepEqual(ids(make('--preset', 'support')), ['_template', ...PRESETS.minimal, ...PRESETS.support].sort())
  assert.deepEqual(ids(make('--preset', 'sales')), ['_template', ...PRESETS.minimal, ...PRESETS.support, ...PRESETS.sales].sort())
  assert.deepEqual(ids(make('--preset', 'all')), readdirSync('plugins').sort())
  assert.deepEqual(ids(make()).filter(i => i === 'meetings'), [], 'default is support')
  // single plugins, with what they need
  const extra = ids(make('--preset', 'minimal', '--plugins', 'tenders,pinecone'))
  for (const id of ['tenders', 'pinecone', 'kanban', 'meetings']) assert.ok(extra.includes(id), id)
  assert.deepEqual(PLUGIN_DEPS.prospecting, ['kanban', 'meetings'])
  assert.deepEqual(pluginSet({ preset: 'minimal', plugins: ['prospecting'] }).filter(i => ['kanban', 'meetings', 'prospecting'].includes(i)), ['kanban', 'meetings', 'prospecting'])
  // nothing dangling: a tool the blueprint names is shipped, and no kept test imports a missing file
  const d = make('--preset', 'minimal')
  for (const t of readdirSync(join(d, 'test')).filter(f => /\.m?js$/.test(f))) {
    for (const m of readFileSync(join(d, 'test', t), 'utf8').matchAll(/\bfrom\s*['"](\.{1,2}\/[^'"]+)['"]/g)) assert.ok(existsSync(resolve(d, 'test', m[1])), `${t} -> ${m[1]}`)
  }
  assert.ok(!existsSync(join(d, 'plugins/kanban')))
})

test('new: a product ships ee/ (every preset), so a customer with a key can turn it on', () => {
  if (!existsSync('ee')) return
  const eeFiles = files(resolve('ee')).filter(f => !f.endsWith('.DS_Store'))
  for (const preset of ['minimal', 'all']) {
    const d = make('--preset', preset)
    for (const f of eeFiles) assert.ok(existsSync(join(d, 'ee', f)), `${preset}: ee/${f}`)
  }
  if (existsSync('ee/sso_oidc/index.js')) assert.ok(existsSync(join(make(), 'ee/sso_oidc/index.js')))
  if (existsSync('ee/LICENSE')) assert.ok(existsSync(join(make(), 'ee/LICENSE')))
})

test('plugin, add, blueprint, info, check inside a project', () => {
  const d = make('--preset', 'minimal', '--slug', 'shop', '--language', 'en')
  link(d)
  const sub = join(d, 'docs'); // found from a subfolder
  const p = cli(['plugin', 'loyalty', '--name', 'Loyalty'], { cwd: sub })
  assert.equal(p.status, 0, p.stderr)
  assert.match(readFileSync(join(d, 'plugins/loyalty/index.js'), 'utf8'), /id: 'loyalty'/)
  const dup = cli(['plugin', 'loyalty'], { cwd: d })
  assert.equal(dup.status, 1); assert.match(dup.stderr, /already exists/)
  assert.equal(cli(['plugin', 'Bad-Id'], { cwd: d }).status, 2)
  assert.equal(cli(['plugin'], { cwd: d }).status, 2)
  assert.equal(cli(['plugin', 'knowledge2', '--nme', 'x'], { cwd: d }).status, 2)
  assert.equal(cli(['plugin', 'x_y'], { cwd: tmp }).status, 1, 'outside a project')
  assert.match(cli(['plugin', 'x_y'], { cwd: tmp }).stderr, /config\/product.yaml/)

  const list = cli(['add', '--list'], { cwd: d })
  assert.match(list.stdout, /meetings\s+needs kanban/)
  const a = cli(['add', 'meetings', 'google_calendar'], { cwd: d })
  assert.equal(a.status, 0, a.stderr)
  assert.ok(existsSync(join(d, 'plugins/meetings/index.js')) && existsSync(join(d, 'plugins/kanban/index.js')), 'dependency added')
  assert.match(a.stdout, /Added plugins\/kanban/)
  assert.ok(existsSync(join(d, 'test/kanban.test.mjs')), 'its test came back')
  const again = cli(['add', 'meetings'], { cwd: d })
  assert.equal(again.status, 0); assert.match(again.stdout, /already in the project/)
  const unk = cli(['add', 'nothing'], { cwd: d })
  assert.equal(unk.status, 2); assert.match(unk.stderr, /Unknown plugin/)

  const b = cli(['blueprint', 'acme', '--name', 'Acme Store', '--language', 'es'], { cwd: d })
  assert.equal(b.status, 0, b.stderr); assert.match(b.stdout, /valid, format 1/)
  const text = readFileSync(join(d, 'blueprints/acme.yaml'), 'utf8')
  assert.match(text, /^format: 1$/m); assert.match(text, /^slug: acme$/m); assert.match(text, /language: es/)
  const bd = cli(['blueprint', 'acme'], { cwd: d })
  assert.equal(bd.status, 1); assert.match(bd.stderr, /already exists/)
  assert.equal(cli(['blueprint', 'Bad Slug'], { cwd: d }).status, 2)
  assert.equal(cli(['blueprint', 'ok-slug', '--language', 'fr'], { cwd: d }).status, 2)
  assert.equal(cli(['blueprint', 'ex', '--example'], { cwd: d }).status, 0)
  assert.ok(existsSync(join(d, 'blueprints/examples/ex.yaml')))

  const info = JSON.parse(cli(['info', '--json'], { cwd: d }).stdout)
  assert.equal(info.home, 'shop'); assert.equal(info.preset, 'minimal'); assert.ok(info.plugins.includes('meetings') && info.plugins.includes('loyalty'))
  assert.deepEqual(info.blueprints, ['acme.yaml', 'shop.yaml'])
  assert.match(cli(['info'], { cwd: d }).stdout, /preset\s+minimal/)

  const ok = cli(['check'], { cwd: d })
  assert.equal(ok.status, 0, ok.stdout + ok.stderr); assert.match(ok.stdout, /All checks passed/)
  writeFileSync(join(d, 'plugins/loyalty/broken.js'), 'export const = ;\n')
  const broken = cli(['check'], { cwd: d })
  assert.equal(broken.status, 1); assert.match(broken.stdout, /FAIL\s+syntax/)
  rmSync(join(d, 'plugins/loyalty/broken.js'))
  writeFileSync(join(d, 'blueprints/acme.yaml'), 'format: 1\nslug: acme\nunknown_key: 1\nspec: {}\n')
  assert.equal(cli(['check'], { cwd: d }).status, 1, 'an invalid blueprint fails the check')
})

test('eval generate and run guard rails', () => {
  const d = make('--preset', 'minimal', '--slug', 'shop')
  link(d)
  const g = cli(['eval', 'generate', '--out', 'evals/shop.evals.yaml'], { cwd: d })
  assert.equal(g.status, 0, g.stderr + g.stdout)
  assert.match(readFileSync(join(d, 'evals/shop.evals.yaml'), 'utf8'), /scenarios|site|gates/)
  assert.equal(cli(['eval', 'generate', '--out', 'evals/shop.evals.yaml'], { cwd: d }).status, 1, 'never overwrites')
  assert.equal(cli(['eval', 'generate', '--out', '../escape.yaml'], { cwd: d }).status, 2)
  assert.equal(cli(['eval', 'generate', 'blueprints/missing.yaml'], { cwd: d }).status, 1)
  assert.equal(cli(['eval', 'bogus'], { cwd: d }).status, 2)
  assert.equal(cli(['eval'], { cwd: d }).status, 2)
  const e = fresh(); const d2 = make('--preset', 'minimal')
  const none = cli(['eval', 'run'], { cwd: d2 })
  assert.equal(none.status, 1); assert.match(none.stderr, /No eval suite/)
  assert.ok(e)
})

test('dev and start hand over to scripts/dev.mjs with the right flags', () => {
  const d = make('--preset', 'minimal')
  writeFileSync(join(d, 'scripts/dev.mjs'), 'console.log("ARGS:" + process.argv.slice(2).join(","))\nprocess.exit(3)\n')
  const dev = cli(['dev', '--offline'], { cwd: d }); assert.equal(dev.status, 3); assert.match(dev.stdout, /ARGS:--offline$/m)
  const start = cli(['start'], { cwd: d }); assert.match(start.stdout, /ARGS:--prod$/m)
  assert.equal(cli(['dev', '--ofline'], { cwd: d }).status, 2)
})

test('doctor on a fake machine: each failure has its fix', async () => {
  const d = make('--preset', 'minimal'); link(d)
  const pg = { connected: true, installed: false, available: true }
  const good = { node: () => '22.23.3', run: () => ({ ok: true, stdout: '12.0.0', missing: false }), tcp: async () => true, portFree: async () => true, pg: async () => pg }
  const byId = r => Object.fromEntries(r.map(x => [x.id, x]))
  const env = { DEEPSEEK_API_KEY: 'sk-never-printed-123', DATABASE_URL: 'postgresql://u:topsecret@db.example:5432/app' }
  let r = byId(await doctor({ root: d, env, probes: { ...good, run: (c, a) => (a[0] === '--test' ? { ok: true, stdout: '' } : good.run()) } }))
  assert.equal(r.node.status, 'ok'); assert.equal(r.postgres.status, 'ok'); assert.equal(r.pgvector.status, 'ok'); assert.equal(r.providers.status, 'ok')
  assert.match(r.providers.label, /DEEPSEEK_API_KEY/)
  assert.doesNotMatch(JSON.stringify(r), /sk-never-printed|topsecret/, 'no secret value, not even in the URL')
  r = byId(await doctor({ root: d, env, probes: { ...good, node: () => '20.1.0' } }))
  assert.equal(r.node.status, 'fail'); assert.match(r.node.fix, /nvm/)
  r = byId(await doctor({ root: d, env, probes: { ...good, run: () => ({ ok: false, missing: true, stdout: '' }) } }))
  assert.equal(r.pnpm.status, 'fail'); assert.match(r.pnpm.fix, /corepack/)
  r = byId(await doctor({ root: d, env, probes: { ...good, tcp: async () => false } }))
  assert.equal(r.postgres.status, 'fail'); assert.match(r.postgres.fix, /docker compose up|Postgres/)
  r = byId(await doctor({ root: d, env, probes: { ...good, pg: async () => ({ connected: true, installed: false, available: false }) } }))
  assert.equal(r.pgvector.status, 'fail'); assert.match(r.pgvector.fix, /pgvector/)
  r = byId(await doctor({ root: d, env, probes: { ...good, pg: async () => ({ connected: false, code: '28P01', reason: 'authentication failed' }) } }))
  assert.equal(r.postgres.status, 'fail'); assert.match(r.postgres.detail, /authentication/)
  const dotenv = readFileSync(join(d, '.env'), 'utf8'); writeFileSync(join(d, '.env'), '')
  r = byId(await doctor({ root: d, env: { DATABASE_URL: '' }, probes: good }))
  writeFileSync(join(d, '.env'), dotenv)
  assert.equal(r.postgres.status, 'fail'); assert.match(r.postgres.fix, /DATABASE_URL/)
  assert.equal(r.providers.status, 'warn')
  r = byId(await doctor({ root: d, env, probes: { ...good, portFree: async () => false } }))
  assert.equal(r.port.status, 'warn')
  writeFileSync(join(d, 'config/product.yaml'), 'name: ""\nhome: X\nservice: ok-svc\nlanguage: fr\ntimezone: Mars/Base\nextra: 1\n')
  r = byId(await doctor({ root: d, env, probes: good }))
  assert.equal(r.product.status, 'fail'); for (const w of ['name', 'home', 'language', 'timezone', 'unknown keys']) assert.match(r.product.detail, new RegExp(w))
  r = byId(await doctor({ root: null, env, probes: good }))
  assert.equal(r.project.status, 'fail')
})

test('doctor command: exit code, names only, real Postgres', () => {
  const d = make('--preset', 'minimal'); link(d)
  const ok = cli(['doctor'], { cwd: d, env: { DATABASE_URL: TEST_DB, DEEPSEEK_API_KEY: 'sk-hidden-value-456', PRESS_PORT: String(40000 + (process.pid % 20000)) } })
  assert.equal(ok.status, 0, ok.stdout + ok.stderr)
  assert.match(ok.stdout, /Postgres reachable/); assert.match(ok.stdout, /pgvector extension/); assert.match(ok.stdout, /DEEPSEEK_API_KEY/)
  assert.match(ok.stdout, /architecture test passes/); assert.match(ok.stdout, /\.env present/)
  assert.doesNotMatch(ok.stdout + ok.stderr, /sk-hidden-value-456/)
  const down = cli(['doctor'], { cwd: d, env: { DATABASE_URL: 'postgresql://press:press@127.0.0.1:1/press' } })
  assert.equal(down.status, 1); assert.match(down.stdout, /FAIL\s+Postgres not reachable/); assert.match(down.stdout, /fix: /)
  const json = JSON.parse(cli(['doctor', '--json'], { cwd: d, env: { DATABASE_URL: TEST_DB } }).stdout)
  assert.ok(json.every(x => x.id && x.status && x.label))
  const outside = cli(['doctor'], { cwd: tmp })
  assert.equal(outside.status, 1); assert.match(outside.stdout, /not inside an AgentPress project/)
  // a fake PATH without pnpm or docker
  const bin = fresh(); mkdirSync(bin)
  const fake = cli(['doctor'], { cwd: d, env: { PATH: bin, DATABASE_URL: TEST_DB } })
  assert.match(fake.stdout, /pnpm not found/); assert.equal(fake.status, 1)
})

/** A plugin folder as a third party would ship it. */
const plugin = (id, { requires, extra = '', perms = "'network:api.acme.test'", version = '2.1.0' } = {}) => {
  const dir = join(fresh(), id); mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.js'), `import { definePressPlugin } from '../../packages/core/src/sdk.js'\n// requires: '^9.0.0' in a comment is not read\nexport default definePressPlugin({\n  id: '${id}',\n  name: 'Acme ${id}',\n  description: 'Test fixture',\n  version: '${version}',\n${requires ? `  requires: '${requires}',\n` : ''}  defaultEnabled: true,\n  permissions: [${perms}],\n  tools: [],${extra}\n})\n`)
  return dir
}

test('plugin install from a folder: validation, hash, permissions, requires, --force', () => {
  const d = make('--preset', 'minimal'); link(d)
  const src = plugin('acme_orders', { requires: '^1.0.0', perms: "'network:api.acme.test', 'storage'" })
  const r = cli(['plugin', 'install', src], { cwd: d })
  assert.equal(r.status, 0, r.stderr + r.stdout)
  assert.ok(existsSync(join(d, 'plugins/acme_orders/index.js')))
  assert.match(r.stdout, /Installed plugins\/acme_orders 2\.1\.0/)
  assert.match(r.stdout, new RegExp(`sha256\\s+${hashFolder(src)}`))
  assert.match(r.stdout, /network:api\.acme\.test/); assert.match(r.stdout, /- storage/)
  assert.match(r.stdout, /requires\s+\^1\.0\.0/)
  // the hash follows the content
  const before = hashFolder(src); writeFileSync(join(src, 'extra.js'), 'export {}\n'); assert.notEqual(hashFolder(src), before)
  // refuses to overwrite, --force replaces, and nothing else changes
  const again = cli(['plugin', 'install', src], { cwd: d })
  assert.equal(again.status, 1); assert.match(again.stderr, /already exists: nothing was written/)
  assert.ok(!existsSync(join(d, 'plugins/acme_orders/extra.js')))
  assert.equal(cli(['plugin', 'install', src, '--force'], { cwd: d }).status, 0)
  assert.ok(existsSync(join(d, 'plugins/acme_orders/extra.js')))
  // an incompatible plugin is refused with the reason, unless --force
  const old = plugin('acme_future', { requires: '^9.0.0' })
  const bad = cli(['plugin', 'install', old], { cwd: d })
  assert.equal(bad.status, 1); assert.match(bad.stderr, /requires platform \^9\.0\.0, this project runs 1\.\d+\.\d+/)
  assert.ok(!existsSync(join(d, 'plugins/acme_future')))
  const forced = cli(['plugin', 'install', old, '--force'], { cwd: d })
  assert.equal(forced.status, 0); assert.match(forced.stderr, /installed anyway/)
  const malformed = cli(['plugin', 'install', plugin('acme_bad_range', { requires: '>=1 <2' })], { cwd: d })
  assert.equal(malformed.status, 1); assert.match(malformed.stderr, /malformed/)
  // validation
  for (const id of ['Bad-Id', 'x', '_hidden']) {
    const dir = plugin(id.replace(/[^a-z0-9_-]/gi, 'x'), {}); writeFileSync(join(dir, 'index.js'), readFileSync(join(dir, 'index.js'), 'utf8').replace(/id: '[^']*'/, `id: '${id}'`))
    const x = cli(['plugin', 'install', dir], { cwd: d })
    assert.equal(x.status, 1, id); assert.match(x.stderr, /Invalid plugin id/)
  }
  const empty = join(fresh(), 'empty'); mkdirSync(empty, { recursive: true })
  assert.match(cli(['plugin', 'install', empty], { cwd: d }).stderr, /no index\.js/)
  assert.equal(cli(['plugin', 'install', join(tmp, 'missing')], { cwd: d }).status, 1)
  const notPlugin = join(tmp, 'a.txt'); writeFileSync(notPlugin, 'x')
  assert.equal(cli(['plugin', 'install', notPlugin], { cwd: d }).status, 2)
  assert.equal(cli(['plugin', 'install'], { cwd: d }).status, 2)
  assert.equal(cli(['plugin', 'install', src, 'more'], { cwd: d }).status, 2)
  const linked = plugin('acme_link'); symlinkSync('/etc/hosts', join(linked, 'hosts'))
  assert.match(cli(['plugin', 'install', linked], { cwd: d }).stderr, /symbolic link/)
  assert.ok(!existsSync(join(d, 'plugins/acme_link')))
  // a shipped example works after install: its SDK import is pointed at the project
  const ex = cli(['plugin', 'install', join(REPO, 'examples/plugins/order_status')], { cwd: d })
  assert.equal(ex.status, 0, ex.stderr); assert.match(ex.stdout, /rewrote the SDK import/)
  assert.match(readFileSync(join(d, 'plugins/order_status/index.js'), 'utf8'), /from '\.\.\/\.\.\/packages\/core\/src\/sdk\.js'/)
  assert.equal(cli(['check'], { cwd: d }).status, 0)
  const architecture = spawnSync(nodeBin(), ['--test', 'test/architecture.test.mjs'], { cwd: d, encoding: 'utf8' })
  assert.equal(architecture.status, 0, architecture.error?.message || architecture.stderr || architecture.stdout)
})

test('plugin install from a .tgz', () => {
  const d = make('--preset', 'minimal'); link(d)
  const src = plugin('acme_pack', { requires: '>=1.0.0 <2.0.0' })
  const dir = fresh(); mkdirSync(dir)
  const tgz = join(dir, 'acme_pack-2.1.0.tgz')
  // npm pack makes `package/index.js`: the same shape
  const stage = join(dir, 'stage'); mkdirSync(join(stage, 'package'), { recursive: true }); writeFileSync(join(stage, 'package/index.js'), readFileSync(join(src, 'index.js')))
  assert.equal(spawnSync('tar', ['-czf', tgz, '-C', stage, 'package']).status, 0)
  const r = cli(['plugin', 'install', tgz], { cwd: d })
  assert.equal(r.status, 0, r.stderr + r.stdout)
  assert.match(r.stdout, new RegExp(`sha256\\s+${createHash('sha256').update(readFileSync(tgz)).digest('hex')}`), 'the hash is the archive file\'s')
  assert.ok(existsSync(join(d, 'plugins/acme_pack/index.js')))
  assert.equal(cli(['plugin', 'install', tgz], { cwd: d }).status, 1)
  // nothing usable inside
  const hollow = join(dir, 'hollow.tgz'); mkdirSync(join(dir, 'h')); writeFileSync(join(dir, 'h/readme.txt'), 'x')
  spawnSync('tar', ['-czf', hollow, '-C', join(dir, 'h'), 'readme.txt'])
  assert.match(cli(['plugin', 'install', hollow], { cwd: d }).stderr, /no index\.js/)
  const junk = join(dir, 'junk.tgz'); writeFileSync(junk, 'not a gzip')
  assert.match(cli(['plugin', 'install', junk], { cwd: d }).stderr, /not a readable/)
  // a link inside the archive is refused before anything is extracted
  const linked = join(dir, 'linked.tgz'); mkdirSync(join(dir, 'l/package'), { recursive: true })
  writeFileSync(join(dir, 'l/package/index.js'), readFileSync(join(src, 'index.js'))); symlinkSync(tmpdir(), join(dir, 'l/package/esc'))
  spawnSync('tar', ['-czf', linked, '-C', join(dir, 'l'), 'package'])
  const lr = cli(['plugin', 'install', linked, '--force'], { cwd: d })
  assert.equal(lr.status, 1)
  assert.match(lr.stderr, /link or special file/)
  assert.equal(readdirSync(tmpdir()).filter(f => f.startsWith('agentpress-plugin-')).length, 0, 'the extraction folder is removed')
})

test('readManifest reads literals only and never runs the plugin', () => {
  const m = readManifest("import x from 'y'\nexport default definePressPlugin({\n  id: 'abc_def',\n  version: \"1.2.3\",\n  requires: '^1.0.0',\n  permissions: ['network:a.test', \"storage\"],\n})")
  assert.deepEqual([m.id, m.version, m.requires, m.permissions, m.defaultEnabled], ['abc_def', '1.2.3', '^1.0.0', ['network:a.test', 'storage'], false])
  assert.equal(readManifest("definePressPlugin({ id: 'a_b',\n  defaultEnabled: flag(),\n})").defaultEnabled, undefined)
  assert.equal(readManifest("definePressPlugin({\n  id: ID,\n})").id, undefined)
})

test('plugin list: id, version, requires, default, permissions; marks an incompatible one', () => {
  const d = make('--preset', 'minimal'); link(d)
  assert.equal(cli(['plugin', 'install', plugin('acme_future', { requires: '^9.0.0' }), '--force'], { cwd: d }).status, 0)
  const text = cli(['plugin', 'list'], { cwd: d })
  assert.equal(text.status, 0, text.stderr)
  assert.match(text.stdout, /acme_future\s+2\.1\.0\s+\^9\.0\.0\s+on\s+network:api\.acme\.test\s+INCOMPATIBLE/)
  assert.match(text.stdout, /http_tools\s+1\.0\.0\s+-\s+\S+\s+network:\*/)
  const json = JSON.parse(cli(['plugin', 'list', '--json'], { cwd: d }).stdout)
  assert.equal(json.plugins.find(p => p.id === 'acme_future').compatible, false)
  assert.equal(json.plugins.find(p => p.id === 'greeting').compatible, null)
  assert.deepEqual(json.plugins.map(p => p.id), [...json.plugins.map(p => p.id)].sort())
  assert.equal(cli(['plugin', 'list', 'extra'], { cwd: d }).status, 2)
})

test('license status and verify: no key, a bad key, env and .env, never printing the key', () => {
  const d = make('--preset', 'minimal'); link(d)
  const none = cli(['license', 'status'], { cwd: d, env: { PRESS_LICENSE_KEY: '' } })
  assert.equal(none.status, 0, none.stderr); assert.match(none.stdout, /Edition\s+Community/); assert.match(none.stdout, /projects\s+3/); assert.match(none.stdout, /agents\s+10/); assert.match(none.stdout, /PRESS_LICENSE_KEY is not set/)
  const key = 'apl2.c2VjcmV0LXBheWxvYWQ.c2lnbmF0dXJl.c2lnbmF0dXJlMg'
  const bad = cli(['license', 'status', '--key', key], { cwd: d })
  assert.equal(bad.status, 1); assert.match(bad.stdout, /problem/); assert.match(bad.stdout, /source\s+--key/)
  assert.doesNotMatch(bad.stdout + bad.stderr, /c2VjcmV0|c2lnbmF0/, 'the key is not echoed')
  const viaEnv = cli(['license', 'status'], { cwd: d, env: { PRESS_LICENSE_KEY: key } })
  assert.equal(viaEnv.status, 1); assert.match(viaEnv.stdout, /PRESS_LICENSE_KEY \(environment\)/)
  writeFileSync(join(d, '.env'), `PRESS_LICENSE_KEY=${key}\n`)
  const viaFile = cli(['license', 'status'], { cwd: d, env: { PRESS_LICENSE_KEY: '' } })
  assert.equal(viaFile.status, 1); assert.match(viaFile.stdout, /PRESS_LICENSE_KEY \(\.env\)/)
  const v = cli(['license', 'verify', 'nonsense'], { cwd: d })
  assert.equal(v.status, 1); assert.match(v.stdout, /formato desconhecido/)
  const j = JSON.parse(cli(['license', 'verify', key, '--json'], { cwd: d }).stdout)
  assert.equal(j.edition, 'community'); assert.ok(j.problem)
  assert.equal(cli(['license'], { cwd: d }).status, 2)
  assert.equal(cli(['license', 'verify'], { cwd: d }).status, 2)
  assert.equal(cli(['license', 'renew'], { cwd: d }).status, 2)
  assert.equal(cli(['license', 'report', 'extra'], { cwd: d }).status, 2)
})

test('license report: the check-in payload plus generatedAt, from the database, with no server', () => {
  const d = make('--preset', 'minimal'); link(d)
  const r = cli(['license', 'report'], { cwd: d, env: { DATABASE_URL: process.env.TEST_DATABASE_URL || 'postgresql://press:press@localhost:5432/press_test', PRESS_LICENSE_KEY: '' } })
  assert.equal(r.status, 0, r.stderr)
  const j = JSON.parse(r.stdout)
  assert.deepEqual(Object.keys(j), ['v', 'instance', 'version', 'edition', 'keyId', 'licensee', 'features', 'ee', 'usage', 'limits', 'atCap', 'runtime', 'node', 'os', 'generatedAt'])
  assert.equal(j.edition, 'community')
})

test('db status: real Postgres, behind, ahead, no tables, unreachable, no URL', async () => {
  const d = make('--preset', 'minimal'); link(d)
  const real = cli(['db', 'status'], { cwd: d, env: { DATABASE_URL: TEST_DB } })
  assert.equal(real.status, 0, real.stdout + real.stderr)
  assert.match(real.stdout, /schema version\s+\d+/); assert.match(real.stdout, /knows up to \d+/); assert.match(real.stdout, /tenants/); assert.match(real.stdout, /agents/)
  assert.doesNotMatch(real.stdout, /press:press/, 'no credentials in the output')
  const json = JSON.parse(cli(['db', 'status', '--json'], { cwd: d, env: { DATABASE_URL: TEST_DB } }).stdout)
  assert.ok(Number.isInteger(json.schemaVersion) && Number.isInteger(json.latestKnown))
  const down = cli(['db', 'status'], { cwd: d, env: { DATABASE_URL: 'postgresql://press:secret@127.0.0.1:1/press' } })
  assert.equal(down.status, 1); assert.match(down.stderr, /127\.0\.0\.1:1\/press is not reachable/); assert.doesNotMatch(down.stderr, /secret/)
  writeFileSync(join(d, '.env'), '')
  const nourl = cli(['db', 'status'], { cwd: d, env: { DATABASE_URL: '' } })
  assert.equal(nourl.status, 1); assert.match(nourl.stderr, /DATABASE_URL is not set/)
  assert.equal(cli(['db', 'status'], { cwd: d, env: { DATABASE_URL: 'mysql://x/y' } }).status, 1)
  assert.equal(cli(['db'], { cwd: d }).status, 2)
  assert.equal(cli(['db', 'migrate'], { cwd: d }).status, 2)
  // a scratch schema in the test database: no tables, then behind, then ahead of the platform
  const pg = createRequire(join(REPO, 'packages/core/package.json'))('pg')
  const schema = `cli_db_${process.pid}`
  const admin = new pg.Client({ connectionString: TEST_DB }); await admin.connect()
  const url = `${TEST_DB}${TEST_DB.includes('?') ? '&' : '?'}options=-c%20search_path%3D${schema}`
  const run = args => cli(args, { cwd: d, env: { DATABASE_URL: url } })
  try {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE; CREATE SCHEMA ${schema}`)
    const empty = run(['db', 'status'])
    assert.equal(empty.status, 0, empty.stderr); assert.match(empty.stdout, /schema version\s+0/); assert.match(empty.stdout, /behind/); assert.match(empty.stdout, /none yet/)
    await admin.query(`CREATE TABLE ${schema}.press_schema_migrations (version INTEGER PRIMARY KEY); CREATE TABLE ${schema}.press_tenants (id TEXT, draft TEXT)`)
    await admin.query(`INSERT INTO ${schema}.press_schema_migrations VALUES (1); INSERT INTO ${schema}.press_tenants VALUES ('a', '{"agents":[{},{}]}'), ('b', '{"agents":[{}]}'), ('c', 'not json')`)
    const ok = JSON.parse(run(['db', 'status', '--json']).stdout)
    assert.deepEqual([ok.schemaVersion, ok.state, ok.tenants, ok.agents], [1, ok.latestKnown === 1 ? 'current' : 'behind', 3, 3])
    await admin.query(`INSERT INTO ${schema}.press_schema_migrations VALUES (999)`)
    const ahead = run(['db', 'status'])
    assert.equal(ahead.status, 1); assert.match(ahead.stdout, /ahead/); assert.match(ahead.stdout, /do not downgrade/)
  } finally { await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await admin.end() }
})

test('upgrade --check: same, behind, ahead; no network; needs --check', () => {
  const d = make('--preset', 'minimal'); link(d)
  const same = cli(['upgrade', '--check'], { cwd: d })
  assert.equal(same.status, 0, same.stderr); assert.match(same.stdout, /Up to date/)
  const coreFile = join(d, 'packages/core/package.json')
  const core = JSON.parse(readFileSync(coreFile, 'utf8'))
  const setVersion = v => { writeFileSync(coreFile, JSON.stringify({ ...core, version: v }, null, 2)); const pj = JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')); pj.agentpress.platform = v; writeFileSync(join(d, 'package.json'), JSON.stringify(pj, null, 2)) }
  setVersion('0.9.0')
  const behind = cli(['upgrade', '--check'], { cwd: d })
  assert.equal(behind.status, 1); assert.match(behind.stdout, /project 0\.9\.0\s+cli 1\./); assert.match(behind.stdout, /upgrade is available/); assert.match(behind.stdout, /docs\/product\.md/); assert.match(behind.stdout, /prompts\/upgrade-platform\.md/)
  assert.equal(JSON.parse(cli(['upgrade', '--check', '--json'], { cwd: d }).stdout).state, 'behind')
  setVersion('99.0.0')
  const ahead = cli(['upgrade', '--check'], { cwd: d })
  assert.equal(ahead.status, 0); assert.match(ahead.stdout, /newer than this CLI/)
  // the record and the files disagree
  const pj = JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')); pj.agentpress.platform = '1.0.0'; writeFileSync(join(d, 'package.json'), JSON.stringify(pj))
  assert.match(cli(['upgrade', '--check'], { cwd: d }).stderr, /copied platform files without updating the record/)
  assert.equal(cli(['upgrade'], { cwd: d }).status, 2)
  assert.equal(cli(['upgrade', '--check', 'x'], { cwd: d }).status, 2)
  assert.equal(cli(['upgrade', '--check'], { cwd: tmp }).status, 1, 'needs a project')
})

test('completion: bash and zsh scripts list every command, load cleanly, work outside a project', () => {
  const bash = cli(['completion', 'bash'], { cwd: tmp })
  assert.equal(bash.status, 0, bash.stderr)
  const zsh = cli(['completion', 'zsh'], { cwd: tmp })
  assert.equal(zsh.status, 0)
  for (const c of Object.keys(COMMANDS)) { assert.ok(bash.stdout.includes(c), `bash: ${c}`); assert.ok(zsh.stdout.includes(`'${c}'`), `zsh: ${c}`) }
  for (const w of ['install', 'retrieval', '--force', '--check', 'verify']) { assert.ok(bash.stdout.includes(w), `bash ${w}`); assert.ok(zsh.stdout.includes(w), `zsh ${w}`) }
  assert.match(bash.stdout, /complete -F _agentpress agentpress/); assert.match(zsh.stdout, /^#compdef agentpress/)
  assert.equal(spawnSync('bash', ['-n'], { input: bash.stdout }).status, 0, 'valid bash')
  if (spawnSync('zsh', ['--version']).status === 0) assert.equal(spawnSync('zsh', ['-n'], { input: zsh.stdout }).status, 0, 'valid zsh')
  assert.equal(cli(['completion'], { cwd: tmp }).status, 2)
  assert.equal(cli(['completion', 'fish'], { cwd: tmp }).status, 2)
})

test('every command has help with a usage line and an example; help <cmd> equals <cmd> --help', () => {
  for (const [name, c] of Object.entries(COMMANDS)) {
    const h = cli(['help', name])
    assert.equal(h.status, 0, name)
    assert.match(h.stdout, new RegExp(`^agentpress ${name}\\b`), name)
    assert.match(h.stdout, /Examples:/, `${name} has examples`)
    assert.ok(c.summary.length > 10, name)
    assert.equal(cli([name, '--help']).stdout, h.stdout, name)
  }
  assert.match(cli(['help', 'plugin']).stdout, /plugin install/)
})

test('every preset: generate, node --check, architecture + core + blueprint-format tests', () => {
  for (const preset of ['minimal', 'support', 'sales', 'all']) {
    const d = make('--preset', preset, '--slug', `p-${preset}`); link(d)
    const bad = files(d).filter(f => /\.(m?js|cjs)$/.test(f) && !f.startsWith('node_modules')).filter(f => spawnSync(nodeBin(), ['--check', f], { cwd: d }).status !== 0)
    assert.deepEqual(bad, [], preset)
    for (const t of ['architecture', 'core', 'blueprint-format']) {
      if (!existsSync(join(d, `test/${t}.test.mjs`))) { assert.notEqual(t, 'architecture'); continue }
      const r = spawnSync(nodeBin(), ['--test', `test/${t}.test.mjs`], { cwd: d, encoding: 'utf8', env: { ...process.env, EMBED_PROVIDER: 'off', TEST_DATABASE_URL: TEST_DB } })
      assert.equal(r.status, 0, `${preset}/${t}: ${r.stdout.slice(-1500)}`)
    }
  }
})

test('npm pack: the tarball has the template, none of AgentPress\'s own content, and creates the same product', { timeout: 600_000 }, () => {
  const dest = join(tmp, 'pack'); mkdirSync(dest)
  const packed = spawnSync('npm', ['pack', '--json', '--pack-destination', dest], { cwd: join(REPO, 'cli'), encoding: 'utf8' })
  assert.equal(packed.status, 0, packed.stderr)
  const info = JSON.parse(packed.stdout)[0]
  assert.ok(!existsSync(join(REPO, 'cli/template')) && !existsSync(join(REPO, 'cli/LICENSE')), 'postpack cleans up')
  const names = info.files.map(f => f.path)
  console.log(`# tarball: ${info.filename}, ${info.size} bytes packed, ${info.unpackedSize} unpacked, ${info.entryCount} files`)
  assert.ok(info.size < 2_000_000, `tarball is ${info.size} bytes`)
  for (const must of ['package.json', 'LICENSE', 'NOTICE', 'README.md', 'bin/agentpress.mjs', 'lib/cli.mjs', 'template/scripts/create.mjs', 'template/_dot_gitignore', 'template/_dot_npmrc', 'template/_dot_pnpm-lock.yaml', 'template/plugins/_template/index.js', 'template/.env.example', 'template/.github/workflows/ci.yml']) assert.ok(names.includes(must), `missing ${must}`)
  if (existsSync(join(REPO, 'ee/sso_oidc/index.js'))) assert.ok(names.includes('template/ee/sso_oidc/index.js'), 'the template ships ee/')
  for (const re of [/(^|\/)\.env$/, /(^|\/)\.env\.(?!example)/, /\/data(-|\/)/, /\/results\//, /\/brand\//, /apps\/site/, /scripts\/site/, /blueprints\/agentpress\.yaml/, /agentpress\.evals\.yaml/, /node_modules/, /test\/(site|cli)\.test\.mjs/, /\.tgz$/]) assert.deepEqual(names.filter(f => re.test(f)), [], String(re))
  const pj = JSON.parse(readFileSync(join(REPO, 'cli/package.json'), 'utf8'))
  assert.equal(pj.private, undefined); assert.equal(pj.name, 'agentpress-core'); assert.equal(pj.license, 'Apache-2.0 AND LicenseRef-AgentPress-Enterprise'); assert.deepEqual(pj.publishConfig, { access: 'public', provenance: true })
  assert.ok(!pj.dependencies, 'no runtime dependencies: npx stays light')

  const ex = join(tmp, 'extracted'); mkdirSync(ex)
  assert.equal(spawnSync('tar', ['-xzf', join(dest, info.filename), '-C', ex]).status, 0)
  const pkgBin = join(ex, 'package/bin/agentpress.mjs')
  assert.equal(cli(['--version'], { bin: pkgBin }).stdout.trim(), pj.version)

  for (const preset of ['support', 'all']) {
    const fromTar = join(tmp, `tar-${preset}`), fromRepo = join(tmp, `repo-${preset}`)
    for (const [dir, bin] of [[fromTar, pkgBin], [fromRepo, BIN]]) {
      const r = cli(['new', dir, '--yes', '--no-install', '--no-git', '--slug', 'same-app', '--name', 'Same App', '--preset', preset, '--provider', 'gemini'], { bin })
      assert.equal(r.status, 0, r.stderr)
    }
    const a = files(fromTar), b = files(fromRepo)
    assert.deepEqual(a, b, `${preset}: same file list`)
    assert.deepEqual(digest(fromTar, a), digest(fromRepo, b), `${preset}: same content`)
    for (const f of ['.gitignore', '.npmrc', 'pnpm-lock.yaml', '.env.example', '.github/workflows/ci.yml', '.env']) assert.ok(a.includes(f), f)
    assert.ok(!a.some(f => f.includes('_dot_')))
  }
  // the product made from the tarball runs
  const d = join(tmp, 'tar-all'); link(d)
  const bad = files(d).filter(f => /\.(m?js|cjs)$/.test(f)).filter(f => spawnSync(nodeBin(), ['--check', f], { cwd: d }).status !== 0)
  assert.deepEqual(bad, [])
  const t = spawnSync(nodeBin(), ['--test', 'test/architecture.test.mjs', 'test/blueprint-format.test.mjs'], { cwd: d, encoding: 'utf8' })
  assert.equal(t.status, 0, t.stdout.slice(-2000))
})
