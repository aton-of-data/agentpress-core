// The commands that work inside a project. Each returns the exit code.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLATFORM, VERSION, loadCreate } from './platform.mjs'
import { doctor, nodeBin, printDoctor } from './doctor.mjs'
import { PROVIDERS, effectiveEnv, listBlueprints, listPlugins, providersSet, readProduct } from './project.mjs'
import { toCliError } from './new.mjs'
import { pluginInstall, pluginList } from './ops.mjs'
import { CliError, out, say, usageError, warn } from './ui.mjs'

const wrap = (fn, vars) => { try { return fn() } catch (e) { throw toCliError(e, vars) } }
const inside = (root, p) => { const r = relative(root, resolve(root, p)); return r && !r.startsWith('..') && !isAbsolute(r) }

/** Validate a blueprint file with the project's own validator, when its dependencies are installed. */
async function validateBlueprint(root, file) {
  let yaml, mod
  try {
    yaml = createRequire(join(root, 'packages/core/package.json'))('js-yaml')
    mod = await import(pathToFileURL(join(root, 'packages/core/src/blueprints.js')).href)
  } catch { return null }
  const bp = yaml.load(readFileSync(file, 'utf8'))
  return [...mod.blueprintProblems(bp), ...mod.validateSpec(bp.spec ?? {})]
}

export async function pluginCmd({ values, positionals, root }) {
  // `install` and `list` are actions; any other word is the id of a new plugin.
  if (positionals[0] === 'install') return pluginInstall({ values, positionals: positionals.slice(1), root })
  if (positionals[0] === 'list') return positionals.length > 1 ? Promise.reject(usageError(`Too many arguments: ${positionals.slice(1).join(' ')}`)) : pluginList({ values, root })
  if (!positionals[0]) throw usageError('Missing plugin id.', 'Usage: agentpress plugin <id> [--name "Display name"] | plugin install <folder|.tgz> [--force] | plugin list')
  if (positionals.length > 1) throw usageError(`Too many arguments: ${positionals.slice(1).join(' ')}`)
  const create = await loadCreate()
  const r = wrap(() => create.createPlugin({ id: positionals[0], name: values.name, root }), {})
  say(`${out.green('Created')} plugins/${r.id}/index.js (${r.name})`)
  say(`  Edit the tools and permissions, then: agentpress check   ${out.dim('and')}   node --test test/architecture.test.mjs`)
  say(`  Guide: docs/plugins.md`)
  return 0
}

export async function addCmd({ values, positionals, root }) {
  const create = await loadCreate()
  if (values.list) {
    const shipped = create.shippedPlugins(PLATFORM)
    say(out.bold('Shipped plugins') + out.dim('  (* = in this project)'))
    for (const id of shipped) say(`  ${listPlugins(root).includes(id) ? '*' : ' '} ${id}${create.PLUGIN_DEPS[id] ? out.dim(`  needs ${create.PLUGIN_DEPS[id].join(', ')}`) : ''}`)
    say(`\n${out.bold('Presets')}`)
    for (const k of create.PRESET_NAMES) say(`  ${k.padEnd(8)} ${create.pluginSet({ preset: k, root: PLATFORM }).join(', ')}`)
    return 0
  }
  if (!positionals.length) throw usageError('Missing plugin id.', 'Usage: agentpress add <plugin...>   (agentpress add --list shows them)')
  if (resolve(PLATFORM) === resolve(root)) { say('This is the platform checkout itself: every plugin is already here.'); return 0 }
  const r = wrap(() => create.addPlugins({ ids: positionals, root, source: PLATFORM }), {})
  for (const id of r.added) say(`${out.green('Added')} plugins/${id}${positionals.includes(id) ? '' : out.dim('  (needed by another plugin)')}`)
  for (const id of r.present) say(out.dim(`  plugins/${id} is already in the project: left as it is`))
  for (const t of r.tests) say(`${out.green('Added')} test/${t}`)
  if (r.added.length) say(`\nRestart the app, then enable the plugin per client in Studio. Run: agentpress check`)
  return 0
}

export async function blueprintCmd({ values, positionals, root }) {
  const slug = positionals[0]
  if (!slug) throw usageError('Missing client slug.', 'Usage: agentpress blueprint <slug> [--name "Client name"] [--language pt-BR|en|es] [--example]')
  const create = await loadCreate()
  if (!create.PRODUCT_SLUG.test(slug)) throw usageError(`Invalid slug "${slug}": use lowercase letters, digits and hyphens (2 to 41 characters).`)
  const product = readProduct(root).data
  const language = values.language ?? (create.LANGUAGES.includes(product.language) ? product.language : 'en')
  if (!create.LANGUAGES.includes(language)) throw usageError(`Invalid language "${language}": use pt-BR, en or es.`)
  const name = String(values.name ?? create.titleOf(slug)).trim()
  if (!name || name.length > 60) throw usageError('Invalid name: 1 to 60 characters.')
  const rel = values.example ? `blueprints/examples/${slug}.yaml` : `blueprints/${slug}.yaml`
  const file = join(root, rel)
  if (existsSync(file)) throw new CliError(`${rel} already exists: nothing was written.`, { hint: 'Pick another slug, or edit that file and bump its version.' })
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, create.starterBlueprint({ name, slug, language }), { flag: 'wx' })
  const problems = await validateBlueprint(root, file)
  if (problems?.length) { rmSync(file); throw new CliError(`The starter blueprint did not validate (${problems.join('; ')}); it was removed.`) }
  say(`${out.green('Created')} ${rel} (${name}, ${language})${problems === null ? out.dim('  not validated: install dependencies first') : out.dim('  valid, format 1')}`)
  say(values.example ? '  Examples are not loaded at boot: import it in Studio.' : '  It is seeded on the next boot; bump its version to apply edits. Guide: docs/blueprints.md')
  return 0
}

const EVAL_FLAGS = ['site', 'only', 'url', 'repeat', 'concurrency', 'gap-ms']
export async function evalCmd({ values, positionals, root }) {
  if (positionals[0] === 'retrieval') return retrievalCmd({ values, positionals: positionals.slice(1), root })
  const [action, file, ...extra] = positionals
  if (!['generate', 'run'].includes(action ?? '')) throw usageError(action ? `Unknown eval action "${action}": use generate, run or retrieval.` : 'Missing eval action: generate, run or retrieval.', 'Usage: agentpress eval generate [blueprint.yaml] [--out file] | agentpress eval run [suite.yaml] [--judge --only x --url u ...] | agentpress eval retrieval <label|check|corpus> [file]')
  if (extra.length) throw usageError(`Too many arguments: ${extra.join(' ')}`)
  if (!existsSync(join(root, 'evals/run.mjs'))) throw new CliError('evals/run.mjs not found in this project.')
  if (action === 'generate') {
    const bp = file ?? `blueprints/${readProduct(root).data.home}.yaml`
    if (!inside(root, bp)) throw usageError(`${bp} is outside the project.`)
    if (!existsSync(resolve(root, bp))) throw new CliError(`${bp} not found.`, { hint: 'Create a client first: agentpress blueprint <slug>' })
    const r = spawnSync(process.execPath, ['evals/run.mjs', 'generate', bp], { cwd: root, encoding: 'utf8' })
    if (r.status !== 0) throw new CliError(`eval generate failed:\n${(r.stderr || r.stdout).trim()}`, { hint: 'Dependencies installed? pnpm install' })
    if (!values.out) { process.stdout.write(r.stdout); return 0 }
    if (!inside(root, values.out)) throw usageError(`${values.out} is outside the project.`)
    const dest = resolve(root, values.out)
    if (existsSync(dest)) throw new CliError(`${values.out} already exists: nothing was written.`)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, r.stdout, { flag: 'wx' })
    say(`${out.green('Created')} ${values.out}  ${out.dim('review it, then: agentpress eval run ' + values.out)}`)
    return 0
  }
  const suites = existsSync(join(root, 'evals')) ? readdirSync(join(root, 'evals')).filter(f => f.endsWith('.evals.yaml') && f !== 'scouts.evals.yaml') : []
  const suite = file ?? (suites.length === 1 ? `evals/${suites[0]}` : undefined)
  if (!suite) throw new CliError(suites.length ? `Several suites found (${suites.join(', ')}): name one.` : 'No eval suite in evals/.', { hint: 'Generate one: agentpress eval generate --out evals/<slug>.evals.yaml' })
  if (!inside(root, suite) || !existsSync(resolve(root, suite))) throw new CliError(`${suite} not found in the project.`)
  const args = ['evals/run.mjs', suite]
  for (const f of EVAL_FLAGS) if (values[f] !== undefined) args.push(`--${f}`, String(values[f]))
  for (const f of ['judge', 'allow-side-effects']) if (values[f]) args.push(`--${f}`)
  return await new Promise(res => spawn(process.execPath, args, { cwd: root, stdio: 'inherit' }).on('exit', c => res(c ?? 1)))
}

const RETRIEVAL_FLAGS = ['site', 'url', 'k', 'max-drift', 'sources', 'baseline', 'save-baseline', 'token']
/** `eval retrieval`: evals/retrieval.mjs, which checks labels for chunk drift before it scores. */
async function retrievalCmd({ values, positionals, root }) {
  const [action, file, ...extra] = positionals
  if (!['label', 'check', 'corpus'].includes(action ?? '')) throw usageError(action ? `Unknown retrieval action "${action}": use label, check or corpus.` : 'Missing retrieval action: label, check or corpus.', 'Usage: agentpress eval retrieval label <queries.txt> | check <labels.jsonl> [--gate recall@5:0.8 --fix --drift-only] | corpus')
  if (extra.length) throw usageError(`Too many arguments: ${extra.join(' ')}`)
  if (action !== 'corpus' && !file) throw usageError(`Missing file for "${action}".`)
  if (file && (!inside(root, file) || !existsSync(resolve(root, file)))) throw new CliError(`${file} not found in the project.`)
  if (!existsSync(join(root, 'evals/retrieval.mjs'))) throw new CliError('evals/retrieval.mjs not found in this project.', { hint: 'Update the platform: docs/product.md' })
  const args = ['evals/retrieval.mjs', action, ...(file ? [file] : [])]
  for (const f of RETRIEVAL_FLAGS) if (values[f] !== undefined) args.push(`--${f}`, String(values[f]))
  for (const g of values.gate ?? []) args.push('--gate', g)
  for (const f of ['fix', 'drift-only']) if (values[f]) args.push(`--${f}`)
  return await new Promise(res => spawn(process.execPath, args, { cwd: root, stdio: 'inherit' }).on('exit', c => res(c ?? 1)))
}

export async function checkCmd({ root }) {
  let failed = 0
  const mark = (ok, label, detail) => { say(`  ${ok ? out.green('ok  ') : out.red('FAIL')}  ${label}`); if (detail) say(`        ${detail}`); if (!ok) failed++ }
  const dirs = ['packages/core/src', 'apps/studio', 'apps/web', 'apps/site', 'scripts', 'scripts/vercel', 'evals']
  const files = [...dirs.flatMap(d => existsSync(join(root, d)) ? readdirSync(join(root, d)).filter(f => /\.(m?js|cjs)$/.test(f)).map(f => join(d, f)) : []),
    ...listPlugins(root).flatMap(id => readdirSync(join(root, 'plugins', id)).filter(f => /\.m?js$/.test(f)).map(f => join('plugins', id, f))),
    'plugins/_template/index.js'].filter(f => existsSync(join(root, f)))
  const bad = []
  for (const f of files) { const r = spawnSync(nodeBin(), ['--check', f], { cwd: root, encoding: 'utf8' }); if (r.status !== 0) bad.push(`${f}: ${(r.stderr.split('\n').find(l => /Error/.test(l)) ?? '').trim()}`) }
  mark(!bad.length, `syntax of ${files.length} files`, bad.join('\n        '))
  const product = readProduct(root)
  mark(!product.problems.length, 'config/product.yaml', product.problems.join('; '))
  let validated = 0
  for (const f of [...listBlueprints(root).map(f => `blueprints/${f}`), ...(existsSync(join(root, 'blueprints/examples')) ? readdirSync(join(root, 'blueprints/examples')).filter(f => f.endsWith('.yaml')).map(f => `blueprints/examples/${f}`) : [])]) {
    let problems
    try { problems = await validateBlueprint(root, join(root, f)) } catch (e) { problems = [`cannot read: ${e.message}`] }
    if (problems === null) { say(`  ${out.yellow('skip')}  blueprints (dependencies not installed)`); break }
    validated++
    mark(!problems.length, f, problems.join('; '))
  }
  if (validated === 0 && listBlueprints(root).length === 0) say(`  ${out.yellow('skip')}  no blueprints`)
  say(failed ? `\n${out.red(`${failed} check${failed > 1 ? 's' : ''} failed.`)}` : `\n${out.green('All checks passed.')}`)
  return failed ? 1 : 0
}

export async function doctorCmd({ values, root }) {
  const results = await doctor({ root })
  if (values.json) { say(JSON.stringify(results, null, 2)); return results.some(r => r.status === 'fail') ? 1 : 0 }
  say(out.bold('AgentPress doctor') + (root ? out.dim(`  ${root}`) : '') + '\n')
  return printDoctor(results)
}

function runDev(root, args) {
  if (!existsSync(join(root, 'scripts/dev.mjs'))) throw new CliError('scripts/dev.mjs not found in this project.')
  return new Promise(res => {
    const child = spawn(process.execPath, ['scripts/dev.mjs', ...args], { cwd: root, stdio: 'inherit' })
    for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s))
    child.on('exit', c => res(c ?? 0))
  })
}
export const devCmd = ({ values, root }) => runDev(root, [...(values.prod ? ['--prod'] : []), ...(values.offline ? ['--offline'] : [])])
export const startCmd = ({ values, root }) => runDev(root, ['--prod', ...(values.offline ? ['--offline'] : [])])

export async function infoCmd({ values, root }) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const product = readProduct(root).data
  const vars = effectiveEnv(root)
  const info = {
    root, name: product.name, home: product.home, service: product.service, language: product.language ?? 'pt-BR', timezone: product.timezone ?? 'UTC',
    platform: pkg.agentpress?.platform ?? null, preset: pkg.agentpress?.preset ?? null, cli: VERSION, node: process.versions.node,
    plugins: listPlugins(root), blueprints: listBlueprints(root),
    providers: { set: providersSet(vars).map(s => s.name), known: Object.values(PROVIDERS).map(p => p.key) },
    env: existsSync(join(root, '.env')),
  }
  if (values.json) { say(JSON.stringify(info, null, 2)); return 0 }
  say(`${out.bold(info.name ?? '(unnamed)')}  ${out.dim(root)}`)
  const row = (k, v) => say(`  ${k.padEnd(11)} ${v}`)
  row('home', `${info.home}  (chat at /c/${info.home})`)
  row('language', `${info.language}   timezone ${info.timezone}`)
  row('platform', `${info.platform ?? '?'}   cli ${info.cli}   node ${info.node}`)
  row('preset', info.preset ?? 'unknown')
  row('plugins', `${info.plugins.length}: ${info.plugins.join(', ')}`)
  row('blueprints', info.blueprints.join(', ') || 'none')
  row('providers', info.providers.set.join(', ') || 'none set (offline)')
  row('.env', info.env ? 'present' : 'missing')
  return 0
}
