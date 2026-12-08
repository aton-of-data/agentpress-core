// `agentpress new`: ask (only when something is missing and a person is there), generate
// through scripts/create.mjs, write .env without any key, install, git init, next steps.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { loadCreate } from './platform.mjs'
import { PROVIDERS, PROVIDER_IDS, validTimezone } from './project.mjs'
import { CliError, out, say, usageError, warn } from './ui.mjs'

const LANGS = ['en', 'pt-BR', 'es']
const PRESET_HELP = { minimal: 'guardrails, knowledge, tools, human handoff', support: 'minimal + business hours, leads, kanban, WhatsApp, director', sales: 'support + meetings, Google Calendar, prospecting', all: 'everything, including cloud knowledge connectors, tenders, demo API' }

/** Create's error codes in this CLI's words. */
const MESSAGES = {
  'no-target': () => 'Missing project folder.',
  'bad-slug': (e, v) => `Invalid slug "${v.slug}": use lowercase letters, digits and hyphens (2 to 41 characters), starting with a letter or digit.`,
  'bad-language': () => 'Invalid language: use pt-BR, en or es.',
  'bad-name': () => 'Invalid name: 1 to 60 characters.',
  'bad-timezone': (e, v) => `Invalid time zone "${v.timezone}": use an IANA name such as America/Sao_Paulo or UTC.`,
  'bad-preset': () => 'Invalid preset: use minimal, support, sales or all.',
  'bad-plugins': e => `Unknown plugin: ${e.message.split(': ')[1]}. List them with: agentpress add --list`,
  'inside-repo': () => 'The target folder cannot be inside the platform source.',
  'contains-repo': () => 'The target folder contains the platform source.',
  'not-empty': () => 'The target folder already exists and is not empty: nothing was written. Pick another folder or empty it.',
  'no-id': () => 'Missing plugin id.',
  'bad-id': (e, v) => `Invalid plugin id: use lowercase letters, digits and underscores (2 to 40 characters), starting with a letter.`,
  'core-word': () => 'That id is already a word the core uses: pick another one.',
  exists: () => 'That plugin already exists in plugins/: nothing was written.',
  'template-changed': () => 'plugins/_template/index.js changed shape: update scripts/create.mjs.',
}
const EXIT = { 'not-empty': 1, exists: 1, 'template-changed': 1 }

export function toCliError(e, vars = {}) {
  if (e instanceof CliError) return e
  const f = MESSAGES[e.code]
  if (!f) return e
  return new CliError(f(e, vars), { exit: EXIT[e.code] ?? 2 })
}

/** Lower-case slug from a folder name, or '' when nothing usable is left. */
export const slugFrom = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 41)

/** .env from .env.example: DATABASE_URL default kept, the chosen provider's key NAME uncommented and empty. */
export function envFor(example, provider) {
  const keys = Object.values(PROVIDERS).map(p => p.key)
  const chosen = PROVIDERS[provider]
  const extras = new Set(chosen?.extra ?? [])
  const lines = example.split('\n').map(line => {
    const m = /^(#\s*)?([A-Z][A-Z0-9_]*)=(.*)$/.exec(line)
    if (!m) return line
    const [, hash, name, value] = m
    if (keys.includes(name)) return name === chosen?.key ? `${name}=` : `# ${name}=${hash ? value : ''}`
    if (extras.has(name)) return `${name}=${value}`
    return line
  })
  let text = lines.join('\n')
  if (!/^DATABASE_URL=/m.test(text)) text += '\nDATABASE_URL=postgresql://press:press@localhost:5432/press\n'
  return text
}

function pnpmCommand() {
  if (spawnSync('pnpm', ['--version'], { stdio: 'ignore' }).status === 0) return ['pnpm']
  if (spawnSync('corepack', ['--version'], { stdio: 'ignore' }).status === 0) return ['corepack', 'pnpm']
  return null
}

function makeAsk() {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const ask = async (q, def, check = () => null) => {
    for (;;) {
      const a = (await rl.question(`${out.bold('?')} ${q}${def !== undefined && def !== '' ? out.dim(` (${def})`) : ''} `)).trim()
      const v = a || def
      const bad = check(v)
      if (!bad) return v
      say(`  ${out.red(bad)}`)
    }
  }
  const choose = (q, list, def, notes = {}) => {
    say(`${out.bold('?')} ${q}`)
    for (const k of list) say(`    ${k === def ? out.cyan('>') : ' '} ${k}${notes[k] ? out.dim(`  ${notes[k]}`) : ''}`)
    return ask('Choice', def, v => (list.includes(v) ? null : `Pick one of: ${list.join(', ')}`))
  }
  const confirm = async (q, def = true) => /^y/i.test(await ask(`${q} [${def ? 'Y/n' : 'y/N'}]`, def ? 'y' : 'n'))
  return { ask, choose, confirm, close: () => rl.close() }
}

/** @param {{ values: Record<string, any>, positionals: string[] }} a */
export async function runNew({ values, positionals }) {
  const create = await loadCreate()
  if (values['package-manager'] && values['package-manager'] !== 'pnpm') throw usageError(`Unsupported package manager "${values['package-manager']}": the platform is set up for pnpm only (workspace, overrides, lockfile).`)
  if (positionals.length > 1) throw usageError(`Too many arguments: ${positionals.slice(1).join(' ')}`, 'Usage: agentpress new [dir] [options]')

  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY) && !values.yes
  const v = { ...values }
  let target = positionals[0]
  const ui = interactive ? makeAsk() : null
  try {
    if (!target && !interactive) throw usageError('Missing project folder.', 'Usage: agentpress new <dir> [--name --slug --language --provider --preset ...]  (or run it in a terminal to be asked)')
    if (interactive) {
      say(`${out.bold('AgentPress')} ${out.dim('new project')}\n`)
      target ??= await ui.ask('Project folder', 'my-app')
      const derived = slugFrom(v.slug ?? basename(resolve(target)))
      v.slug ??= await ui.ask('Slug (machine name, chat at /c/<slug>)', derived, s => (/^[a-z0-9][a-z0-9-]{1,40}$/.test(s) ? null : 'Lowercase letters, digits, hyphens; 2 to 41 characters'))
      v.name ??= await ui.ask('Product name', create.titleOf(v.slug), s => (s && s.length <= 60 ? null : '1 to 60 characters'))
      v.language ??= await ui.choose('Language of the panel and new clients', LANGS, 'en')
      v.preset ??= await ui.choose('Plugin preset (folders left out are not copied)', create.PRESET_NAMES, 'support', PRESET_HELP)
      v.provider ??= await ui.choose('AI provider (no key is asked: you add it to .env)', PROVIDER_IDS, 'deepseek')
      v.timezone ??= await ui.ask('Time zone (IANA)', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', s => (validTimezone(s) ? null : 'Use an IANA name such as America/Sao_Paulo or UTC'))
      if (!values['no-install']) v['no-install'] = !(await ui.confirm('Install dependencies now (pnpm install)?'))
      if (!values['no-git']) v['no-git'] = !(await ui.confirm('Run git init?'))
    }
  } finally { ui?.close() }

  const dir = resolve(target)
  const slug = v.slug ?? slugFrom(basename(dir))
  const language = v.language ?? 'en'
  const provider = v.provider ?? 'deepseek'
  const preset = v.preset ?? 'support'
  const plugins = v.plugins ? String(v.plugins).split(',').map(s => s.trim()).filter(Boolean) : []
  if (!PROVIDER_IDS.includes(provider)) throw usageError(`Invalid provider "${provider}": use ${PROVIDER_IDS.join(', ')}.`)
  if (v.timezone !== undefined && !validTimezone(v.timezone)) throw usageError(`Invalid time zone "${v.timezone}": use an IANA name such as America/Sao_Paulo or UTC.`)
  const vars = { slug, timezone: v.timezone }

  let r
  try { r = create.createProduct({ target: dir, name: v.name, slug, language, preset, plugins, timezone: v.timezone }) } catch (e) { throw toCliError(e, vars) }

  // .env: the platform's example with the DATABASE_URL default and the provider's key NAME, empty.
  const example = join(dir, '.env.example')
  writeFileSync(join(dir, '.env'), envFor(existsSync(example) ? readFileSync(example, 'utf8') : '', provider), { mode: 0o600 })

  const rel = relative(process.cwd(), dir) || '.'
  say(`\n${out.green('Created')} ${out.bold(r.name)} in ${dir}`)
  say(out.dim(`  preset ${preset}: ${r.plugins.length} plugins (${r.plugins.join(', ')})`))
  if (r.dropped.length) say(out.dim(`  tests left out (they need plugins this preset does not ship): ${r.dropped.join(', ')}`))

  let installed = false, failed = false
  const pm = pnpmCommand()
  if (!v['no-install']) {
    if (!pm) { warn('pnpm not found: skipped the install. Run `corepack enable` (or `npm i -g pnpm`), then `pnpm install`.'); failed = true }
    else {
      say(out.cyan('\n-> pnpm install'))
      const i = spawnSync(pm[0], [...pm.slice(1), 'install'], { cwd: dir, stdio: 'inherit' })
      installed = i.status === 0
      if (!installed) { warn('the install failed; the project was created. Fix the error above and run `pnpm install` inside it.'); failed = true }
    }
  }
  if (!v['no-git']) {
    const g = spawnSync('git', ['--version'], { stdio: 'ignore' })
    if (g.status !== 0) warn('git not found: skipped git init.')
    else if (spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir, stdio: 'ignore' }).status === 0) say(out.dim('  already inside a git repository: skipped git init'))
    else { spawnSync('git', ['init', '-q'], { cwd: dir }); say(out.dim('  git repository initialised (no commit made)')) }
  }

  const key = PROVIDERS[provider]?.key
  say(`\n${out.bold('Next steps')}`)
  if (rel !== '.') say(`  cd ${rel}`)
  if (!installed) say('  pnpm install')
  if (key) say(`  ${out.dim('# add your key to .env (never commit it):')} ${key}=`)
  else say(`  ${out.dim('# no provider chosen: the app runs offline until you add a key to .env')}`)
  say(`  agentpress doctor   ${out.dim('# or: npx agentpress-core doctor')}`)
  say(`  pnpm dev            ${out.dim(`# Studio at /press/studio/, chat at /c/${slug} (starts Postgres with Docker if needed)`)}`)
  say(`\nEdit blueprints/${slug}.yaml (bump its version to apply) and config/product.yaml. Guides in docs/.`)
  say(`With an AI coding agent: open this folder in it and ask it to set the assistant up for your business ${out.dim('(AGENTS.md and .claude/skills guide it)')}.\n`)
  return failed ? 1 : 0
}
