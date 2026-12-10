import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deploymentUrl } from '../cli/lib/setup.mjs'

test('setup: the deployment URL is read from what `vercel deploy` prints on stdout', () => {
  assert.equal(deploymentUrl('https://my-app-abc123-team.vercel.app\n'), 'https://my-app-abc123-team.vercel.app')
  assert.equal(deploymentUrl('my-app-abc123-team.vercel.app'), 'https://my-app-abc123-team.vercel.app')
  assert.equal(deploymentUrl('Production: https://my-app-abc123.vercel.app [3s]'), 'https://my-app-abc123.vercel.app')
  assert.equal(deploymentUrl('https://my-app.vercel.app.evil.com'), null, 'a look-alike host is refused')
  assert.equal(deploymentUrl('Production: https://my-app-abc123-team.vercel.app [3m]\n'), 'https://my-app-abc123-team.vercel.app')
  assert.equal(deploymentUrl(JSON.stringify({ deployment: { url: 'my-app-x.vercel.app' } })), 'https://my-app-x.vercel.app')
  assert.equal(deploymentUrl(JSON.stringify({ url: 'my-app-y.vercel.app' })), 'https://my-app-y.vercel.app')
  assert.equal(deploymentUrl(''), null)
})

test('setup: no secret is typed, no .env is written, variables go to Vercel on stdin', () => {
  const src = readFileSync(new URL('../cli/lib/setup.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /writeFileSync|setRawMode|PRESS_ADMIN_PASSWORD|API_KEY/)
  assert.match(src, /function setEnv\(cwd, name, value, \{ sensitive = true \} = \{\}\)/, 'secrets are sensitive unless a call says otherwise')
  assert.match(src, /'env', 'add', name, '--environment', 'production', '--force', \.\.\.\(sensitive \? \['--sensitive'\] : \[\]\), '--yes'\], \{ input: value/)
  assert.deepEqual([...src.matchAll(/sensitive: false/g)].length, [...src.matchAll(/setEnv\(root, 'PRESS_PUBLIC_URL'/g)].length, 'only the public URL is not sensitive')
  assert.match(src, /'--billing-plan'/)
  assert.match(src, /'--meta'/)
  assert.doesNotMatch(src, /'-m'|'--plan'/)
})

// ── The one-command install, end to end against a stub `vercel` on PATH (the real one is never run) ──
const CLI = fileURLToPath(new URL('../cli/bin/agentpress.mjs', import.meta.url))

/**
 * A fake `vercel` (68.9.0, so no npx) and `pnpm` that log their arguments and keep Vercel's state in a
 * JSON file, plus a preload that answers the first-access probe (`needsAdmin` from FAKE_NEEDS_ADMIN).
 */
function sandbox({ loggedIn = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'ap-setup-')))
  const bin = join(base, 'bin'), work = join(base, 'work')
  mkdirSync(bin); mkdirSync(work)
  const state = join(base, 'state.json'), log = join(base, 'calls.log')
  writeFileSync(state, JSON.stringify({ loggedIn, projects: [], env: {}, sensitive: {}, deployed: false }))
  writeFileSync(log, '')
  writeFileSync(join(bin, 'vercel'), `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path')
const args = process.argv.slice(2), S = ${JSON.stringify(state)}
const st = JSON.parse(fs.readFileSync(S, 'utf8'))
const save = () => fs.writeFileSync(S, JSON.stringify(st))
fs.appendFileSync(${JSON.stringify(log)}, 'vercel ' + args.join(' ') + '\\n')
const flag = f => args[args.indexOf(f) + 1]
const [a, b] = args
const done = (out = '', code = 0) => { if (out) process.stdout.write(out + '\\n'); process.exit(code) }
if (a === '--version') done('Vercel CLI 68.9.0')
if (a === 'whoami') st.loggedIn ? done('student') : (process.stderr.write('Error: not logged in\\n'), process.exit(1))
if (a === 'login') done('', 1)
if (a === 'link') {
  const n = flag('--project')
  if (!st.projects.includes(n)) { process.stderr.write('Error: project not found\\n'); process.exit(1) }
  fs.mkdirSync('.vercel', { recursive: true }); fs.writeFileSync('.vercel/project.json', JSON.stringify({ projectId: 'prj_' + n, orgId: 'team_x' })); done()
}
if (a === 'project' && b === 'add') { st.projects.push(args[2]); save(); done() }
if (a === 'project' && b === 'ls') done(JSON.stringify({ projects: st.projects.map(n => ({ id: 'prj_' + n, name: n, latestProductionUrl: st.deployed ? 'https://' + n + '.vercel.app' : null })) }))
if (a === 'env' && b === 'ls') done(JSON.stringify({ envs: Object.keys(st.env).map(key => ({ key })) }))
if (a === 'env' && b === 'add') { st.env[args[2]] = fs.readFileSync(0, 'utf8'); st.sensitive[args[2]] = args.includes('--sensitive'); save(); done() }
if (a === 'integration') { st.env.DATABASE_URL = 'postgresql://neon.test/db'; save(); done() }
if (a === 'deploy') { st.deployed = true; save(); done('https://' + path.basename(process.cwd()) + '-abc123-team.vercel.app') }
if (a === 'inspect') done(JSON.stringify({ aliases: [] }))
done('', 1)
`, { mode: 0o755 })
  writeFileSync(join(bin, 'pnpm'), `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(log)}, 'pnpm ' + process.argv.slice(2).join(' ') + '\\n')\n`, { mode: 0o755 })
  const preload = join(base, 'fetch.mjs')
  writeFileSync(preload, "globalThis.fetch = async () => ({ ok: true, json: async () => ({ needsAdmin: process.env.FAKE_NEEDS_ADMIN === '1' }) })\n")
  const run = (args = [], { needsAdmin = true, lang = 'pt_BR.UTF-8', cwd = work } = {}) => {
    writeFileSync(log, '')
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, CLI, 'setup', ...args], {
      cwd, encoding: 'utf8', input: '',
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, LANG: lang, LC_ALL: '', LC_MESSAGES: '', NO_COLOR: '1', FAKE_NEEDS_ADMIN: needsAdmin ? '1' : '0' },
    })
    return { ...r, calls: readFileSync(log, 'utf8').trim().split('\n').filter(l => l && !l.endsWith('--version')), state: JSON.parse(readFileSync(state, 'utf8')) }
  }
  return { base, work, run, cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

test('setup: from an empty folder it creates the project, then Vercel, Neon, keys and deploy, in that order', () => {
  const box = sandbox()
  try {
    const r = box.run()
    assert.equal(r.status, 0, r.stderr)
    assert.ok(existsSync(join(box.work, 'config/product.yaml')) && existsSync(join(box.work, 'pnpm-lock.yaml')), 'scaffolded in the folder itself')
    assert.match(readFileSync(join(box.work, 'config/product.yaml'), 'utf8'), /^language: pt-BR/m, 'Portuguese system, Portuguese project')
    assert.deepEqual(r.calls.map(c => c.replace(/ --(environment|force|sensitive|yes|json).*$/, '').replace(/ --name .*$/, '')), [
      'pnpm install --lockfile-only',
      'vercel whoami', 'vercel whoami',
      'vercel link', 'vercel project add work', 'vercel link',
      'vercel env ls',
      'vercel integration add neon', 'vercel env ls',
      'vercel env add PRESS_SECRET',
      'vercel project ls',
      'vercel env add PRESS_SETUP_CODE',
      'vercel deploy --prod',
      'vercel project ls',
      'vercel env add PRESS_PUBLIC_URL',
      'vercel deploy --prod',
    ])
    assert.equal(r.state.env.PRESS_PUBLIC_URL, 'https://work.vercel.app', 'the project address, never a per-deployment URL')
    assert.deepEqual(r.state.sensitive, { PRESS_SECRET: true, PRESS_SETUP_CODE: true, PRESS_PUBLIC_URL: false })
    const code = r.state.env.PRESS_SETUP_CODE
    assert.match(code, /^[A-Za-z0-9_-]{32}\.\d+$/, '192-bit code with its expiry')
    const ttl = Number(code.split('.')[1]) - Date.now() / 1000
    assert.ok(ttl > 71.9 * 3600 && ttl <= 72 * 3600, '72 hours')
    assert.ok(!r.stdout.includes(r.state.env.PRESS_SECRET), 'the secret is never shown')
    for (const n of [1, 2, 3, 4, 5, 6]) assert.match(r.stdout, new RegExp(`^${n}/6 `, 'm'))
    const tail = r.stdout.trimEnd().split('\n').slice(-3)
    assert.deepEqual(tail, [`https://work.vercel.app/press/studio/#/primeiro-acesso?codigo=${code}`, '', 'Abra o link, crie sua conta e cole a chave da IA em Modelos e provedores.'])
  } finally { box.cleanup() }
})

test('setup: a second run resumes and redoes nothing; with the admin still missing it only makes a new link', () => {
  const box = sandbox()
  try {
    assert.equal(box.run().status, 0)
    const done = box.run([], { needsAdmin: false })
    assert.equal(done.status, 0, done.stderr)
    assert.deepEqual(done.calls, ['vercel whoami', 'vercel whoami', 'vercel env ls --environment production --json', 'vercel project ls --json'], 'no scaffold, link, database, secret or deploy')
    assert.match(done.stdout, /o projeto já existe/)
    assert.match(done.stdout, /já está no ar e nada mudou/)
    assert.ok(done.stdout.trimEnd().endsWith('https://work.vercel.app/press/studio/\n\nAbra o link e entre com a sua conta.'))

    const before = box.run([], { needsAdmin: false }).state
    const again = box.run([], { needsAdmin: true })
    assert.equal(again.status, 0, again.stderr)
    assert.deepEqual(again.calls.filter(c => !/whoami|env ls|project ls/.test(c)).map(c => c.split(' --')[0]), ['vercel env add PRESS_SETUP_CODE', 'vercel deploy'], 'one new code, one deploy')
    assert.equal(again.state.env.PRESS_SECRET, before.env.PRESS_SECRET, 'PRESS_SECRET is never rotated')
    assert.notEqual(again.state.env.PRESS_SETUP_CODE, before.env.PRESS_SETUP_CODE)
    assert.ok(again.stdout.includes(`#/primeiro-acesso?codigo=${again.state.env.PRESS_SETUP_CODE}`))
  } finally { box.cleanup() }
})

test('setup: in a folder that is not empty the project goes into ./agentpress, found again on the next run', () => {
  const box = sandbox()
  try {
    writeFileSync(join(box.work, 'notes.txt'), 'mine')
    const r = box.run([], { lang: 'en_US.UTF-8' })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(existsSync(join(box.work, 'agentpress/config/product.yaml')))
    assert.match(readFileSync(join(box.work, 'agentpress/config/product.yaml'), 'utf8'), /^language: en/m)
    assert.ok(r.stdout.trimEnd().endsWith('Open the link, create your account and paste the AI key in Models and providers.'))
    const again = box.run([], { lang: 'en_US.UTF-8', needsAdmin: false })
    assert.equal(again.status, 0, again.stderr)
    assert.ok(!again.calls.some(c => /pnpm|deploy|project add|integration/.test(c)))
  } finally { box.cleanup() }
})

test('setup: not logged in to Vercel and no terminal: one sentence that says what to do', () => {
  const box = sandbox({ loggedIn: false })
  try {
    const r = box.run()
    assert.equal(r.status, 1)
    assert.equal(r.stderr.trim(), 'erro: Você não está conectado à Vercel: rode `vercel login` num terminal, confirme no navegador e rode este comando de novo.')
    assert.ok(!r.calls.some(c => /login|link|deploy|env add/.test(c)), 'nothing else is attempted, and login is not started without a terminal')
    assert.ok(existsSync(join(box.work, 'config/product.yaml')), 'the project stays: the next run resumes from it')
  } finally { box.cleanup() }
})

test('setup: --no-deploy stops before publishing and makes no first-access code', () => {
  const box = sandbox()
  try {
    const r = box.run(['--no-deploy'])
    assert.equal(r.status, 0, r.stderr)
    assert.ok(!r.calls.some(c => /deploy --prod|PRESS_SETUP_CODE/.test(c)))
    assert.equal(box.run(['--deploy', '--no-deploy']).status, 2)
  } finally { box.cleanup() }
})

test('setup: the project starts with no client, and an instance with none boots and serves', async () => {
  const box = sandbox()
  let app
  try {
    assert.equal(box.run(['--no-deploy']).status, 0)
    const bps = join(box.work, 'blueprints')
    assert.deepEqual(readdirSync(bps).filter(f => /\.ya?ml$/.test(f)), [], 'no starter blueprint: the free edition\'s 3 clients are all the person\'s')
    assert.doesNotMatch(readFileSync(join(box.work, 'README.md'), 'utf8'), /its own client is/)

    const { startApp } = await import('./helpers.mjs')
    const { syncManagedBlueprints } = await import('../packages/core/src/blueprints.js')
    app = await startApp()
    assert.deepEqual(await syncManagedBlueprints(app.store, null, bps), [], 'nothing to sync at boot')
    assert.equal(app.store.listTenants().length, 0)
    const health = await fetch(`${app.base}/press/health`)
    assert.equal(health.status, 200)
    assert.equal((await health.json()).ok, true)
    assert.equal((await fetch(`${app.base}/press/studio/`)).status, 200)
    const root = await fetch(`${app.base}/`, { redirect: 'manual' })
    assert.ok(root.status < 500, `/ answered ${root.status}`)
    assert.equal((await fetch(`${app.base}/c/padaria-central`)).status, 200, 'the chat page is static')
    const site = await fetch(`${app.base}/press/v1/site/padaria-central?visitor=v_0123456789abcdef`)
    assert.ok(site.status >= 400 && site.status < 500, `unknown client: ${site.status}`)
    const chat = await fetch(`${app.base}/press/v1/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ site: 'padaria-central', visitor: 'v_0123456789abcdef', text: 'oi' }) })
    assert.ok(chat.status >= 400 && chat.status < 500, `chat to an unknown client: ${chat.status}`)
    assert.deepEqual((await app.api('GET', '/tenants')).data, [], 'Studio opens on an empty client list')
    app.registry.edition = (await import('../packages/core/src/edition.js')).readLicense('')
    for (const slug of ['padaria-central', 'clinica-sorriso', 'imobiliaria-horizonte']) {
      const r = await app.api('POST', '/tenants', { body: { slug, name: slug } })
      assert.equal(r.status, 200, `${slug}: ${JSON.stringify(r.data)}`)
    }
    assert.equal(app.store.listTenants().length, 3, 'the course\'s three clients fit the free edition')
    assert.notEqual((await app.api('POST', '/tenants', { body: { slug: 'quarto-cliente', name: 'Quarto' } })).status, 200, 'and that is the cap')
  } finally { await app?.close(); box.cleanup() }
})
