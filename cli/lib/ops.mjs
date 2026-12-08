// Operating a product: plugin install and list, licence, database status, upgrade check.
// The CLI is published alone, so anything from the platform is loaded from the PROJECT's own files at run time.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { VERSION } from './platform.mjs'
import { effectiveEnv, listPlugins } from './project.mjs'
import { CliError, out, say, usageError, warn } from './ui.mjs'

const PLUGIN_ID = /^[a-z0-9_]{2,40}$/
const SKIP = new Set(['node_modules', '.git'])
const importProject = (root, rel) => import(pathToFileURL(join(root, rel)).href)

/** The platform version of the project: packages/core/package.json, which is what actually runs. */
export function platformVersionOf(root) {
  try { return JSON.parse(readFileSync(join(root, 'packages/core/package.json'), 'utf8')).version ?? null } catch { return null }
}

/**
 * Read a plugin's manifest WITHOUT running it: a conservative regex over index.js (comment lines removed).
 * It sees only literal values; a field built by code comes back as undefined.
 * @param {string} source text of plugins/<id>/index.js
 * @returns {{ id?: string, name?: string, version?: string, requires?: string, permissions: string[], defaultEnabled?: boolean }}
 */
export function readManifest(source) {
  const text = source.split(/\r?\n/).filter(l => !l.trimStart().startsWith('//')).join('\n')
  const at = text.search(/definePressPlugin\s*\(/)
  const head = at >= 0 ? text.slice(at) : text
  const str = key => new RegExp(`^[ \\t]*${key}:\\s*(['"])((?:(?!\\1).)*)\\1`, 'm').exec(head)?.[2]
  const perms = /^[ \t]*permissions:\s*\[([^\]]*)\]/m.exec(head)?.[1]
  const de = /^[ \t]*defaultEnabled:\s*(true|false)\b/m.exec(head)?.[1]
  return {
    id: str('id'), name: str('name'), version: str('version'), requires: str('requires'),
    permissions: perms ? [...perms.matchAll(/(['"])((?:(?!\1).)*)\1/g)].map(m => m[2]) : [],
    defaultEnabled: de !== undefined ? de === 'true' : /defaultEnabled\s*:/.test(head) ? undefined : false,
  }
}

/** Every regular file below `dir` (relative, sorted); refuses anything that is not a plain file or folder. */
function walk(dir, base = dir, found = []) {
  for (const name of readdirSync(dir).sort()) {
    if (SKIP.has(name)) continue
    const full = join(dir, name), st = lstatSync(full)
    if (st.isSymbolicLink()) throw new CliError(`${full.slice(base.length + 1)} is a symbolic link: plugins must contain plain files only.`)
    if (st.isDirectory()) walk(full, base, found)
    else if (st.isFile()) found.push(full.slice(base.length + 1))
    else throw new CliError(`${full.slice(base.length + 1)} is not a regular file.`)
  }
  return found
}

/** sha256 of a folder: over the sorted relative paths and the hash of each file's content. */
export function hashFolder(dir) {
  const h = createHash('sha256')
  for (const f of walk(dir)) h.update(`${f}\0${createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')}\n`)
  return h.digest('hex')
}
const hashFile = file => createHash('sha256').update(readFileSync(file)).digest('hex')

/** The folder inside an extracted archive that holds index.js (the root, or a single top folder such as `package/`). */
function pluginRootIn(dir) {
  if (existsSync(join(dir, 'index.js'))) return dir
  const dirs = readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory())
  if (dirs.length === 1 && existsSync(join(dir, dirs[0].name, 'index.js'))) return join(dir, dirs[0].name)
  return null
}

function extractTgz(file, dest) {
  const list = spawnSync('tar', ['-tzf', file], { encoding: 'utf8' })
  if (list.error?.code === 'ENOENT') throw new CliError('tar was not found on this machine.', { hint: 'Install tar (macOS and Linux have it; on Windows use WSL), or unpack the archive and give the folder.' })
  if (list.status !== 0) throw new CliError(`${basename(file)} is not a readable .tgz archive.`)
  for (const name of list.stdout.split('\n').filter(Boolean)) {
    if (name.startsWith('/') || name.split('/').includes('..')) throw new CliError(`The archive holds an unsafe path (${name}): nothing was installed.`)
  }
  // Names alone do not show links: GNU tar follows a symlink an archive created earlier. Only
  // regular files and folders are accepted, checked before anything is written.
  const types = spawnSync('tar', ['-tvzf', file], { encoding: 'utf8' })
  if (types.status !== 0) throw new CliError(`${basename(file)} is not a readable .tgz archive.`)
  for (const line of types.stdout.split('\n').filter(Boolean)) {
    if (line[0] !== '-' && line[0] !== 'd') throw new CliError(`The archive holds a link or special file (${line.trim().split(/\s+/).slice(-3).join(' ')}): nothing was installed.`)
  }
  const x = spawnSync('tar', ['-xzf', file, '-C', dest, '--no-same-owner', '--no-same-permissions'], { encoding: 'utf8' })
  if (x.status !== 0) throw new CliError(`Could not extract ${basename(file)}: ${(x.stderr || '').trim().split('\n')[0]}`)
}

/**
 * `plugin install <folder|.tgz> [--force]`
 * @param {{ values: any, positionals: string[], root: string }} a
 */
export async function pluginInstall({ values, positionals, root }) {
  const [src, ...extra] = positionals
  if (!src) throw usageError('Missing source.', 'Usage: agentpress plugin install <path-to-folder | path-to-.tgz> [--force]')
  if (extra.length) throw usageError(`Too many arguments: ${extra.join(' ')}`)
  const from = resolve(src)
  if (!existsSync(from)) throw new CliError(`${src} not found.`, { hint: 'The CLI installs from a local folder or .tgz only. For an npm package: npm pack <package>, then give the .tgz.' })
  const st = statSync(from)
  let work = null, folder, sha, kind
  try {
    if (st.isDirectory()) { folder = from; kind = 'folder' }
    else if (/\.(tgz|tar\.gz)$/.test(from)) {
      work = mkdtempSync(join(tmpdir(), 'agentpress-plugin-'))
      extractTgz(from, work)
      folder = pluginRootIn(work)
      if (!folder) throw new CliError('The archive has no index.js at its top (or in its single top folder).')
      kind = 'archive'
    } else throw usageError(`${src} is neither a folder nor a .tgz archive.`)
    if (!existsSync(join(folder, 'index.js'))) throw new CliError(`${src} has no index.js: it is not a plugin.`)
    const files = walk(folder)  // refuses links and special files before anything is copied
    sha = kind === 'archive' ? hashFile(from) : hashFolder(folder)
    const m = readManifest(readFileSync(join(folder, 'index.js'), 'utf8'))
    const id = m.id ?? (kind === 'folder' ? basename(folder) : undefined)
    if (!id) throw new CliError('The plugin declares no literal `id:` in index.js and the folder name cannot stand in for an archive.')
    if (!PLUGIN_ID.test(id) || id.startsWith('_')) throw new CliError(`Invalid plugin id "${id}": use [a-z0-9_]{2,40}, not starting with "_".`)
    if (m.id && kind === 'folder' && basename(folder) !== m.id) warn(`The folder is named "${basename(folder)}" but the plugin id is "${m.id}": it is installed as plugins/${m.id}.`)
    const dest = join(root, 'plugins', id)
    if (existsSync(dest) && !values.force) throw new CliError(`plugins/${id} already exists: nothing was written.`, { hint: 'Use --force to replace it (your changes in that folder are lost).' })

    const platform = platformVersionOf(root)
    if (m.requires) {
      let verdict = null  // null: could not check
      try {
        const semver = await importProject(root, 'packages/core/src/semver.js')
        verdict = !semver.validRange(m.requires) ? `has a malformed "requires" (${m.requires})` : platform && !semver.satisfies(platform, m.requires) ? `requires platform ${m.requires}, this project runs ${platform}` : true
      } catch { /* the project has no semver.js */ }
      if (verdict === null) warn(`Could not check "requires: ${m.requires}": the project has no packages/core/src/semver.js.`)
      else if (verdict !== true && !values.force) throw new CliError(`${id} ${verdict}: nothing was written.`, { hint: 'Use a release of the plugin that supports this platform, or --force to install it anyway (the core will skip it at boot).' })
      else if (verdict !== true) warn(`${id} ${verdict}: installed anyway (--force).`)
    }

    if (existsSync(dest)) rmSync(dest, { recursive: true, force: true })
    mkdirSync(dest, { recursive: true })
    for (const f of files) { mkdirSync(join(dest, f, '..'), { recursive: true }); cpSync(join(folder, f), join(dest, f)) }
    // Example plugins live one folder deeper than a project plugin: point their SDK import at the project.
    const fixed = []
    for (const f of files.filter(f => /\.m?js$/.test(f))) {
      const text = readFileSync(join(dest, f), 'utf8')
      const next = text.replace(/(['"])((?:\.\.\/){3})packages\/core\/src\/sdk\.js\1/g, '$1../../packages/core/src/sdk.js$1')
      if (next !== text) { writeFileSync(join(dest, f), next); fixed.push(f) }
    }

    say(`${out.green('Installed')} plugins/${id}${m.version ? ` ${m.version}` : ''}${m.name ? out.dim(`  (${m.name})`) : ''}`)
    say(`  source     ${kind === 'archive' ? 'archive' : 'folder'} ${from}`)
    say(`  sha256     ${sha}   ${out.dim(kind === 'archive' ? '(of the archive file)' : '(sorted paths and file contents)')}`)
    say(`  requires   ${m.requires ?? 'not declared'}${m.requires && platform ? out.dim(`   platform here: ${platform}`) : ''}`)
    say(`  permissions ${m.permissions.length ? '' : 'none declared'}`.trimEnd())
    for (const p of m.permissions) say(`    - ${p}${p === 'network:*' ? out.yellow('   any host') : ''}`)
    if (fixed.length) say(out.dim(`  rewrote the SDK import in ${fixed.join(', ')} (examples sit one folder deeper)`))
    say(`\nReview the code before you enable it: it runs inside your server. Then: agentpress check   ${out.dim('and')}   node --test test/architecture.test.mjs`)
    say('Restart the app and enable the plugin per client in Studio.')
    return 0
  } finally { if (work) rmSync(work, { recursive: true, force: true }) }
}

/** `plugin list [--json]`: the manifest fields, read statically (index.js is never run). */
export async function pluginList({ values, root }) {
  const platform = platformVersionOf(root)
  let semver = null
  try { semver = await importProject(root, 'packages/core/src/semver.js') } catch { /* no check */ }
  const rows = listPlugins(root).map(dir => {
    const m = readManifest(readFileSync(join(root, 'plugins', dir, 'index.js'), 'utf8'))
    const compatible = m.requires && semver && platform ? semver.satisfies(platform, m.requires) : null
    return { id: m.id ?? dir, folder: dir, version: m.version ?? null, requires: m.requires ?? null, compatible, defaultEnabled: m.defaultEnabled ?? null, permissions: m.permissions }
  })
  if (values.json) { say(JSON.stringify({ platform, plugins: rows }, null, 2)); return 0 }
  say(out.bold(`Plugins in this project (${rows.length})`) + out.dim(`   platform ${platform ?? '?'}   read from the source, not run`))
  const w = Math.max(2, ...rows.map(r => r.id.length))
  say(out.dim(`  ${'id'.padEnd(w)}  ${'version'.padEnd(8)} ${'requires'.padEnd(12)} default  permissions`))
  for (const r of rows) {
    const flag = r.compatible === false ? out.red('  INCOMPATIBLE') : ''
    say(`  ${r.id.padEnd(w)}  ${(r.version ?? '?').padEnd(8)} ${(r.requires ?? '-').padEnd(12)} ${(r.defaultEnabled === null ? '?' : r.defaultEnabled ? 'on' : 'off').padEnd(7)}  ${r.permissions.join(', ') || '-'}${flag}`)
  }
  say(out.dim('\n"default" is defaultEnabled (a plugin that does not set it is off until a client enables it). "?" means a value that is not a plain literal in index.js.'))
  return 0
}

/** The licence key: --key, else PRESS_LICENSE_KEY from the environment or .env. The key itself is never printed. */
async function licenseOf(root, key) {
  let mod
  try { mod = await importProject(root, 'packages/core/src/edition.js') } catch { throw new CliError('packages/core/src/edition.js not found in this project.', { hint: 'Update the platform: docs/product.md' }) }
  return mod.readLicense(key)
}
function printLicense(e, source) {
  const cap = n => (n === null ? 'unlimited' : String(n))
  say(`${out.bold('Edition')}   ${e.label}${e.problem ? out.dim('   (Community: the key was not accepted)') : ''}`)
  say(`  source     ${source}`)
  if (e.licensee) say(`  licensee   ${e.licensee}`)
  say(`  projects   ${cap(e.projects)}`)
  say(`  agents     ${cap(e.agents)}`)
  say(`  features   ${e.features.join(', ') || 'none'}`)
  say(`  expires    ${e.expires ?? 'never'}${e.grace ? out.yellow('   expired: inside the grace period') : ''}`)
  if (e.problem) say(`  ${out.red('problem')}    ${e.problem}`)
}

/**
 * `license report`: the usage report for an installation that cannot reach the check-in server.
 * Reads the project's database (read-only, except that it keeps the instance id it needs) and prints the check-in payload as JSON.
 */
async function licenseReport(root) {
  const env = effectiveEnv(root)
  if (!env.DATABASE_URL) throw new CliError('DATABASE_URL is not set.', { hint: 'Add DATABASE_URL=postgresql://press:press@localhost:5432/press to .env' })
  let pg, checkin, edition
  try { pg = createRequire(join(root, 'packages/core/package.json'))('pg') } catch { throw new CliError('The project has no pg module: dependencies are not installed.', { hint: 'pnpm install' }) }
  try { [checkin, edition] = await Promise.all([importProject(root, 'packages/core/src/checkin.js'), importProject(root, 'packages/core/src/edition.js')]) } catch { throw new CliError('This platform version has no usage report.', { hint: 'Update the platform: docs/product.md' }) }
  const client = new pg.Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 4000 })
  try { await client.connect() } catch (e) { throw new CliError(`Postgres is not reachable (${e.code ?? 'error'}).`, { hint: 'Start it or fix DATABASE_URL. agentpress doctor shows more.' }) }
  try {
    const setting = async k => { try { const r = await client.query('SELECT value FROM press_settings WHERE key = $1', [k]); return r.rows[0] ? JSON.parse(r.rows[0].value) : null } catch { return null } }
    let rows = []
    try { rows = (await client.query('SELECT draft FROM press_tenants')).rows } catch { /* tables are created on first start */ }
    const agents = rows.reduce((n, r) => { try { const sp = JSON.parse(r.draft); return n + (Array.isArray(sp?.agents) ? sp.agents.length : 0) } catch { return n } }, 0)
    const key = env.PRESS_LICENSE_KEY || await setting('license_key') || ''
    let instance = await setting('checkin_instance')
    if (typeof instance !== 'string' || instance.length < 16) {
      instance = (await import('node:crypto')).randomUUID()
      try { await client.query('INSERT INTO press_settings(key, value) VALUES($1, $2) ON CONFLICT(key) DO NOTHING', ['checkin_instance', JSON.stringify(instance)]) } catch { /* not created yet: the id is not kept */ }
    }
    let ee = []
    try { ee = readdirSync(join(root, 'ee'), { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('_') && existsSync(join(root, 'ee', d.name, 'index.js'))).map(d => d.name).sort() } catch { /* no ee folder */ }
    const payload = checkin.buildPayload({ edition: edition.readLicense(key), usage: { projects: rows.length, agents }, instance, key, ee, env: process.env })
    return { ...payload, generatedAt: new Date().toISOString() }
  } finally { await client.end().catch(() => {}) }
}

/** `license status [--key k]`, `license verify <key>` and `license report`. */
export async function licenseCmd({ values, positionals, root }) {
  const [action, arg, ...extra] = positionals
  if (!['status', 'verify', 'report'].includes(action ?? '')) throw usageError(action ? `Unknown license action "${action}": use status, verify or report.` : 'Missing license action: status, verify or report.', 'Usage: agentpress license status [--key <key>] | agentpress license verify <key> | agentpress license report')
  if (extra.length) throw usageError(`Too many arguments: ${extra.join(' ')}`)
  if (action === 'report') {
    if (arg) throw usageError(`Unexpected argument: ${arg}`, 'Usage: agentpress license report')
    say(JSON.stringify(await licenseReport(root), null, 2))
    return 0
  }
  let key, source
  if (action === 'verify') {
    if (!arg) throw usageError('Missing key.', 'Usage: agentpress license verify <key>')
    key = arg; source = 'the key you gave'
  } else {
    if (arg) throw usageError(`Unexpected argument: ${arg}`, 'Usage: agentpress license status [--key <key>]')
    if (values.key) { key = values.key; source = '--key' }
    else {
      key = effectiveEnv(root).PRESS_LICENSE_KEY
      source = key ? (process.env.PRESS_LICENSE_KEY ? 'PRESS_LICENSE_KEY (environment)' : 'PRESS_LICENSE_KEY (.env)') : 'none: PRESS_LICENSE_KEY is not set'
    }
  }
  const e = await licenseOf(root, key)
  if (values.json) { say(JSON.stringify({ ...e, source }, null, 2)); return key && e.problem ? 1 : 0 }
  printLicense(e, source)
  if (key && e.problem) return 1
  if (!key) say(out.dim('\nNo key: Community edition. A key lifts the caps (docs/editions.md).'))
  return 0
}

const hostOf = u => `${u.hostname}:${u.port || 5432}${u.pathname}`
/** `db status`: schema version against what this platform knows, and what is stored. Nothing is changed. */
export async function dbCmd({ values, positionals, root }) {
  if (positionals[0] !== 'status' || positionals.length > 1) throw usageError(positionals[0] ? `Unknown db action "${positionals[0]}": use status.` : 'Missing db action: status.', 'Usage: agentpress db status [--json]')
  const url = effectiveEnv(root).DATABASE_URL
  if (!url) throw new CliError('DATABASE_URL is not set.', { hint: 'Add DATABASE_URL=postgresql://press:press@localhost:5432/press to .env' })
  let u
  try { u = new URL(url) } catch { /* below */ }
  if (!u || !/^postgres(ql)?:$/.test(u.protocol)) throw new CliError('DATABASE_URL is not a postgres:// URL.', { hint: 'Fix DATABASE_URL in .env' })
  let pg
  try { pg = createRequire(join(root, 'packages/core/package.json'))('pg') } catch { throw new CliError('The project has no pg module: dependencies are not installed.', { hint: 'pnpm install' }) }
  let latest = null
  try { latest = (await importProject(root, 'packages/core/src/migrations.js')).latestVersion() } catch { /* shown as unknown */ }
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 4000 })
  try { await client.connect() } catch (e) {
    const why = e.code === '28P01' ? 'authentication failed' : e.code === '3D000' ? 'the database does not exist' : e.code === 'ECONNREFUSED' || e.code === 'ETIMEDOUT' || /timeout/i.test(e.message ?? '') ? 'nothing is listening there' : (e.message ?? 'error').replace(/postgres(ql)?:\/\/\S+/g, '<url>')
    throw new CliError(`Postgres at ${hostOf(u)} is not reachable: ${why}.`, { hint: e.code === '3D000' ? `createdb ${u.pathname.slice(1)}   # or change the name in DATABASE_URL` : 'Start it (docker compose up -d postgres) or fix DATABASE_URL. agentpress doctor shows more.' })
  }
  try {
    const has = async t => (await client.query('SELECT to_regclass($1) AS t', [t])).rows[0].t !== null
    const version = (await has('press_schema_migrations')) ? Number((await client.query('SELECT COALESCE(MAX(version), 0) AS v FROM press_schema_migrations')).rows[0].v) : 0
    let tenants = null, agents = null
    if (await has('press_tenants')) {
      const rows = (await client.query('SELECT draft FROM press_tenants')).rows
      tenants = rows.length
      agents = rows.reduce((n, r) => { try { const s = JSON.parse(r.draft); return n + (Array.isArray(s?.agents) ? s.agents.length : 0) } catch { return n } }, 0)
    }
    const state = latest === null ? 'unknown' : version === latest ? 'current' : version < latest ? 'behind' : 'ahead'
    if (values.json) { say(JSON.stringify({ database: hostOf(u), schemaVersion: version, latestKnown: latest, state, tenants, agents }, null, 2)); return state === 'ahead' ? 1 : 0 }
    say(`${out.bold('Database')}  ${hostOf(u)}`)
    say(`  schema version  ${version}   ${out.dim(`this platform knows up to ${latest ?? '?'}`)}`)
    if (state === 'current') say(`  ${out.green('up to date')}`)
    else if (state === 'behind') say(`  ${out.yellow('behind')}: the pending migrations run on the next start of the app (they run in one transaction).`)
    else if (state === 'ahead') say(`  ${out.red('ahead')}: the database was migrated by a newer platform. Upgrade the platform; do not downgrade (agentpress upgrade --check).`)
    say(`  tenants         ${tenants ?? out.dim('none yet (tables are created on first start)')}`)
    say(`  agents          ${agents ?? out.dim('none yet')}   ${out.dim('in the drafts of the tenants')}`)
    return state === 'ahead' ? 1 : 0
  } finally { await client.end().catch(() => {}) }
}

const triple = v => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? '')); return m ? [+m[1], +m[2], +m[3]] : null }
const cmp = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0 }

/** `upgrade --check`: this project's platform version against the CLI's. No network. */
export async function upgradeCmd({ values, positionals, root }) {
  if (positionals.length) throw usageError(`Unexpected argument: ${positionals[0]}`, 'Usage: agentpress upgrade --check')
  if (!values.check) throw usageError('The CLI does not upgrade a project by itself: use --check to see what to do.', 'Usage: agentpress upgrade --check')
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const recorded = pkg.agentpress?.platform ?? null
  const running = platformVersionOf(root)
  const project = triple(running) ? running : recorded
  const a = triple(project), b = triple(VERSION)
  if (!a) throw new CliError('Cannot tell the platform version of this project (packages/core/package.json and package.json agentpress.platform).')
  if (recorded && running && recorded !== running) warn(`package.json says platform ${recorded}, but packages/core is ${running}: someone copied platform files without updating the record.`)
  const c = cmp(a, b)
  const state = c === 0 ? 'current' : c < 0 ? 'behind' : 'ahead'
  if (values.json) { say(JSON.stringify({ project, recorded, cli: VERSION, state }, null, 2)); return state === 'behind' ? 1 : 0 }
  say(`${out.bold('Platform')}  project ${project}   cli ${VERSION}`)
  if (state === 'current') { say(out.green('Up to date: this CLI carries the same platform release as the project.')); return 0 }
  if (state === 'ahead') {
    say(out.yellow(`The project (${project}) is newer than this CLI (${VERSION}).`))
    say('Use a newer CLI: npx agentpress-core@latest <command>')
    return 0
  }
  say(out.yellow(`This CLI carries ${VERSION}; the project runs ${project}. An upgrade is available.`))
  say(`
To upgrade (the CLI does not change files for you; no network call was made):
  1. Work on a branch. Read CHANGELOG.md from ${project} to ${VERSION}, "Upgrading" first.
  2. Take the platform paths from the new release and keep your own plugins, blueprints and evals.
  3. pnpm install --frozen-lockfile && pnpm check && pnpm test && agentpress doctor
  4. agentpress db status   (pending migrations run on the next start)
  5. Run the evals on a staging instance, then deploy.
Steps: docs/product.md, "Taking platform updates". With an agent: prompts/upgrade-platform.md.`)
  return 1
}
