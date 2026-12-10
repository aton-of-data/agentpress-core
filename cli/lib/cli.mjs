// Command table, help and dispatch. Exit codes: 0 ok, 1 refusal or failure, 2 usage mistake.
import { parseArgs } from 'node:util'
import { addCmd, blueprintCmd, checkCmd, devCmd, doctorCmd, evalCmd, infoCmd, pluginCmd, startCmd } from './commands.mjs'
import { completionScript } from './completion.mjs'
import { runNew } from './new.mjs'
import { dbCmd, licenseCmd, upgradeCmd } from './ops.mjs'
import { setupCmd } from './setup.mjs'
import { VERSION } from './platform.mjs'
import { findProject } from './project.mjs'
import { CliError, closest, errc, out, say, usageError } from './ui.mjs'

const str = (description, short) => ({ type: 'string', ...(short ? { short } : {}), description })
const bool = (description, short) => ({ type: 'boolean', ...(short ? { short } : {}), description })
const JSON_FLAG = { json: bool('machine-readable output') }

/** @type {Record<string, { summary: string, usage: string, options: Record<string, any>, project: boolean, run: Function, examples?: string[] }>} */
export const COMMANDS = {
  new: {
    summary: 'Create a new project (Studio, chat, plugins) from this package',
    usage: 'new [dir] [options]', project: false, run: runNew,
    options: {
      name: str('product name shown in Studio (default: from the slug)'), slug: str('machine name and chat slug (default: from the folder)'),
      language: str('pt-BR | en | es (default en)'), provider: str('deepseek | anthropic | openai | gemini | openrouter | local | none (default deepseek)'),
      preset: str('minimal | support | sales | all: plugin folders to ship (default support)'), plugins: str('extra plugin ids, comma separated'),
      timezone: str('IANA time zone written to config/product.yaml, e.g. America/Sao_Paulo'),
      'package-manager': str('only pnpm is supported'), 'no-install': bool('do not run pnpm install'), 'no-git': bool('do not run git init'),
      yes: bool('never ask: use flags and defaults', 'y'),
    },
    examples: ['agentpress-core new my-app', 'agentpress-core new shop --name "Shop AI" --language en --provider anthropic --preset sales --yes', 'agentpress-core new bot --yes --no-install --no-git'],
  },
  plugin: {
    summary: 'Create a plugin from the template, install one from a folder or .tgz, or list them', usage: 'plugin <id> [--name "Name"] | plugin install <folder | file.tgz> [--force] | plugin list [--json]', project: true, run: pluginCmd,
    options: { name: str('create: display name shown in Studio'), force: bool('install: replace an existing plugin, or install one that needs another platform version'), json: bool('list: machine-readable output') },
    examples: ['agentpress plugin loyalty --name "Loyalty points"', 'agentpress plugin install ../acme-plugins/order_status', 'agentpress plugin install ./order_status-1.0.0.tgz --force', 'agentpress plugin list'],
  },
  add: { summary: 'Copy a shipped plugin (and its dependencies and tests) into the project', usage: 'add <plugin...> | add --list', project: true, run: addCmd, options: { list: bool('list shipped plugins and presets') }, examples: ['agentpress add meetings', 'agentpress add --list'] },
  blueprint: {
    summary: 'Write a starter client (blueprint format 1)', usage: 'blueprint <slug> [--name "Name"] [--language pt-BR|en|es] [--example]', project: true, run: blueprintCmd,
    options: { name: str('client name'), language: str('pt-BR | en | es (default: the product language)'), example: bool('write into blueprints/examples/ (not loaded at boot)') },
    examples: ['agentpress blueprint acme --name "Acme Store"'],
  },
  eval: {
    summary: 'Generate or run an eval suite, or check retrieval and chunk drift', usage: 'eval generate [blueprint.yaml] [--out file] | eval run [suite.yaml] [options] | eval retrieval <label|check|corpus> [file] [options]', project: true, run: evalCmd,
    options: { out: str('generate: write the suite here (refuses to overwrite)'), judge: bool('run: add the LLM rubric'), only: str('run: a category or scenario id prefix'), url: str('run, retrieval: server URL (default local)'), site: str('run, retrieval: client slug'), repeat: str('run: repeat each scenario'), concurrency: str('run: parallel scenarios'), 'gap-ms': str('run: pause between messages'), 'allow-side-effects': bool('run: allow scenarios with side effects'),
      k: str('retrieval: cutoff for every metric (default 5)'), gate: { type: 'string', multiple: true, description: 'retrieval: gate such as recall@5:0.8 (repeat)' }, fix: bool('retrieval check: re-anchor moved labels in the file'), 'drift-only': bool('retrieval check: labels against the corpus, no scoring'), 'max-drift': str('retrieval check: share of drifted labels tolerated (default 0)'), sources: str('retrieval: collections or plugin:<id>, comma separated'), baseline: str('retrieval check: earlier report for delta gates'), 'save-baseline': str('retrieval check: write this report here'), token: str('retrieval: admin token (default PRESS_ADMIN_TOKEN or data/admin-token.txt)') },
    examples: ['agentpress eval generate --out evals/acme.evals.yaml', 'agentpress eval run evals/acme.evals.yaml --judge', 'agentpress eval retrieval label queries.txt --site acme > evals/acme.judgments.jsonl', 'agentpress eval retrieval check evals/acme.judgments.jsonl --gate recall@5:0.8 --fix'],
  },
  check: { summary: 'Syntax of every source file, product.yaml and blueprints', usage: 'check', project: true, run: checkCmd, options: {}, examples: ['agentpress check'] },
  license: {
    summary: 'Show or verify the licence key (edition, caps, expiry); the key is never printed', usage: 'license status [--key <key>] [--json] | license verify <key> [--json] | license report', project: true, run: licenseCmd,
    options: { key: str('status: verify this key instead of PRESS_LICENSE_KEY'), ...JSON_FLAG },
    examples: ['agentpress license status', 'agentpress license verify apl2.<payload>.<ed25519>.<ml-dsa-65>', 'agentpress license report > usage.json'],
  },
  db: {
    summary: 'Database status: schema version against this platform, tenants and agents (read-only)', usage: 'db status [--json]', project: true, run: dbCmd,
    options: JSON_FLAG, examples: ['agentpress db status', 'DATABASE_URL=postgresql://press:press@localhost:5432/press agentpress db status --json'],
  },
  upgrade: {
    summary: 'Compare the project platform version with this CLI and say how to upgrade (no network)', usage: 'upgrade --check [--json]', project: true, run: upgradeCmd,
    options: { check: bool('compare and print what to do (the only mode)'), ...JSON_FLAG }, examples: ['agentpress upgrade --check'],
  },
  completion: {
    summary: 'Print a shell completion script', usage: 'completion bash|zsh', project: false, run: ({ positionals }) => { if (positionals.length > 1) throw usageError(`Too many arguments: ${positionals.slice(1).join(' ')}`); process.stdout.write(completionScript(positionals[0], COMMANDS)); return 0 },
    options: {}, examples: ['source <(agentpress completion bash)', 'agentpress completion zsh > ~/.zfunc/_agentpress'],
  },
  doctor: { summary: 'Check Node, pnpm, Docker, Postgres + pgvector, .env, ports and the platform rules', usage: 'doctor [--json]', project: false, run: doctorCmd, options: JSON_FLAG, examples: ['agentpress doctor', 'agentpress doctor --json'] },
  dev: { summary: 'Run the app locally (demo mode, starts Postgres with Docker if needed)', usage: 'dev [--offline] [--prod]', project: true, run: devCmd, options: { offline: bool('no model calls'), prod: bool('production mode') }, examples: ['agentpress dev', 'agentpress dev --offline'] },
  start: { summary: 'Run the app in production mode', usage: 'start [--offline]', project: true, run: startCmd, options: { offline: bool('no model calls') }, examples: ['agentpress start'] },
  setup: {
    summary: 'The one-command install: create the project (in an empty folder), put it online on Vercel + Neon and print the first-access link (no secret typed, no .env)',
    usage: 'setup [options]', project: false, run: setupCmd,
    options: {
      'no-deploy': bool('stop before publishing (database and variables only)'), deploy: bool('publish even when nothing changed'),
      name: str('project and Vercel project name (default: the folder name, or agentpress in a folder that is not empty)'),
      region: str('Neon region: gru1 (São Paulo, default), iad1, fra1, …'),
      'new-code': bool('make a new one-time first-access code even if the admin account seems to exist'),
    },
    examples: ['npx agentpress-core setup', 'agentpress setup --region iad1', 'agentpress setup --no-deploy', 'agentpress setup --new-code'],
  },
  info: { summary: 'Show the project: identity, preset, plugins, blueprints, provider variables set', usage: 'info [--json]', project: true, run: infoCmd, options: JSON_FLAG, examples: ['agentpress info', 'agentpress info --json'] },
}
const NAMES = [...Object.keys(COMMANDS), 'help']

const helpLine = (flag, o) => `  ${o.short ? `-${o.short}, ` : '    '}--${flag}${o.type === 'string' ? ' <v>' : ''}`.padEnd(28) + o.description
export function helpFor(name) {
  const c = COMMANDS[name]
  const lines = [`${out.bold(`agentpress ${c.usage}`)}`, '', c.summary, '']
  const flags = Object.entries(c.options)
  if (flags.length) lines.push('Options:', ...flags.map(([f, o]) => helpLine(f, o)), '')
  if (c.examples) lines.push('Examples:', ...c.examples.map(e => `  ${e}`), '')
  lines.push(c.project ? 'Run it inside a project (the folder with config/product.yaml, or below it).' : '')
  return lines.join('\n').trimEnd()
}
export function helpAll() {
  return [
    `${out.bold('agentpress')} ${out.dim(`v${VERSION}`)}: create and manage agentic admin panels (Studio, chat, plugins)`, '',
    'Usage:  npx agentpress-core setup          create a project here and put it online (one command)',
    '        npx agentpress-core new my-app     create a project to work on locally',
    '        agentpress <command> [options]       inside a project', '',
    'Commands:', ...Object.entries(COMMANDS).map(([n, c]) => `  ${n.padEnd(11)} ${c.summary}`), '  help        Show help: agentpress help [command]', '',
    'Global:  -h, --help   -v, --version', 'Exit codes: 0 ok, 1 failure or refusal, 2 usage mistake. NO_COLOR is honoured.', 'Docs: docs/cli.md',
  ].join('\n')
}

function parse(name, args) {
  const c = COMMANDS[name]
  try {
    return parseArgs({ args, options: { ...c.options, help: bool('show help', 'h') }, allowPositionals: true, strict: true })
  } catch (e) {
    const flag = /'(-{1,2}[^'\s]+)/.exec(e.message)?.[1]
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
      const guess = closest((flag ?? '').replace(/^-+/, ''), [...Object.keys(c.options), 'help'])
      throw usageError(`Unknown option ${flag} for "${name}".`, guess ? `Did you mean --${guess}?` : `See: agentpress help ${name}`)
    }
    throw usageError(e.message.split('\n')[0], `See: agentpress help ${name}`)
  }
}

/** @returns {Promise<number>} the exit code */
export async function main(argv) {
  try {
    if (argv[0] === '--version' || argv[0] === '-v') { say(VERSION); return 0 }
    if (!argv.length || argv[0] === '--help' || argv[0] === '-h') { say(helpAll()); return 0 }
    const [name, ...rest] = argv
    if (name === 'help') {
      if (!rest[0]) { say(helpAll()); return 0 }
      if (!COMMANDS[rest[0]]) throw unknownCommand(rest[0])
      say(helpFor(rest[0])); return 0
    }
    if (name.startsWith('-')) throw usageError(`Unknown option ${name}.`, closest(name.replace(/^-+/, ''), ['help', 'version']) ? `Did you mean --${closest(name.replace(/^-+/, ''), ['help', 'version'])}?` : 'See: agentpress help')
    if (!COMMANDS[name]) throw unknownCommand(name)
    const { values, positionals } = parse(name, rest)
    if (values.help) { say(helpFor(name)); return 0 }
    const root = findProject()
    if (COMMANDS[name].project && !root) throw new CliError(`"${name}" runs inside a project, and config/product.yaml was not found here or above.`, { hint: 'Create one with: agentpress-core new my-app' })
    return (await COMMANDS[name].run({ values, positionals, root })) ?? 0
  } catch (e) {
    if (e instanceof CliError) {
      process.stderr.write(`${errc.red(e.label ?? 'error:')} ${e.message}\n`)
      if (e.hint) process.stderr.write(`${e.hint}\n`)
      return e.exit
    }
    process.stderr.write(`${errc.red('error:')} ${e?.message ?? e}\n`)
    return 1
  }
}

function unknownCommand(name) {
  const guess = closest(name, NAMES)
  return usageError(`Unknown command "${name}".`, guess ? `Did you mean "${guess}"? Run: agentpress help` : 'Run: agentpress help')
}
