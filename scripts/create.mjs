#!/usr/bin/env node
// Generators, no dependencies:
//
//   pnpm create:product ../loja-ia --name "Loja IA" --slug loja-ia
//   pnpm create:plugin loyalty --name "Fidelidade"
//
// `product` copies the platform (an allowlist, never secrets, data or the
// product's own content) into a new folder and gives it its own identity
// (config/product.yaml), a starter client and a README. `plugin` copies
// plugins/_template under a new id. Guide: docs/product.md, docs/plugins.md.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

export const PRODUCT_SLUG = /^[a-z0-9][a-z0-9-]{1,40}$/
export const LANGUAGES = ['pt-BR', 'en', 'es']
export const PLUGIN_ID = /^[a-z][a-z0-9_]{1,39}$/

/** What a product takes from the platform. Everything else stays here. */
const COPY = [
  'packages', 'plugins', 'ee', 'locales', 'profiles/press', 'apps/studio', 'apps/web', 'config', 'scripts', 'test', 'docs', 'evals/run.mjs', 'evals/retrieval.mjs',
  'docker-compose.yml', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.nvmrc', '.npmrc', '.gitignore', '.env.example', '.vercelignore',
  'vercel.json', 'NOTICE', 'CONTRIBUTING.md', 'SECURITY.md', '.github/workflows', 'Dockerfile', '.dockerignore',
  '.claude/skills', '.claude/agents',
]
/** Plugins a product starts with. Each preset adds to the one before; `all` is every shipped folder. */
export const PRESETS = {
  minimal: ['content_guard', 'pii_redact', 'greeting', 'knowledge', 'http_tools', 'datetime', 'calculator', 'observability', 'human_handoff'],
  support: ['business_hours', 'lead_capture', 'kanban', 'channel_whatsapp', 'director'],
  sales: ['meetings', 'google_calendar', 'prospecting'],
  all: null,
}
const PRESET_BASE = { minimal: [], support: ['minimal'], sales: ['minimal', 'support'], all: [] }
export const PRESET_NAMES = Object.keys(PRESETS)
/** A plugin that needs others on disk to work. */
export const PLUGIN_DEPS = { meetings: ['kanban'], prospecting: ['kanban', 'meetings'], tenders: ['kanban', 'meetings'] }

/** Plugin folders a shipped platform has (the template is not one). */
export const shippedPlugins = (root = ROOT) => readdirSync(join(root, 'plugins'), { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('_')).map(d => d.name).sort()

/** The plugin ids a preset plus extras ship, dependencies included. */
export function pluginSet({ preset = 'support', plugins = [], root = ROOT }) {
  if (!PRESET_NAMES.includes(preset)) fail(`--preset: um de ${PRESET_NAMES.join(', ')}`, 'bad-preset')
  const shipped = shippedPlugins(root)
  const unknown = plugins.filter(id => !shipped.includes(id))
  if (unknown.length) fail(`plugin desconhecido: ${unknown.join(', ')}`, 'bad-plugins')
  const set = new Set(preset === 'all' ? shipped : [...PRESET_BASE[preset], preset].flatMap(k => PRESETS[k]))
  for (const id of plugins) set.add(id)
  for (const id of [...set]) for (const d of PLUGIN_DEPS[id] ?? []) set.add(d)
  for (const id of [...set]) for (const d of PLUGIN_DEPS[id] ?? []) set.add(d)
  return [...set].filter(id => shipped.includes(id)).sort()
}

/** Never copied, at any depth: secrets, state, installs, output and generated files. */
const NEVER = name => name === 'node_modules' || name === '.DS_Store' || name === 'cordis.yml' || name === 'results' || /^\.env(?!\.example$)/.test(name) || /^data(-|$)/.test(name) || /\.log$/.test(name)
/** Parts of the platform that are the AgentPress product's own content. */
// The illustrated and translated guides stay in the repository (pictures would triple the npm package);
// the pages a product keeps link to them on GitHub.
const OWN = new Set(['scripts/site', 'scripts/docs-screenshots.mjs', 'docs/images', 'docs/pt-BR', 'docs/es', 'docs/studio-guide.md', 'test/cli.test.mjs', 'test/edition.test.mjs', 'docs/open-source.md', 'docs/release-audit.md', 'scripts/docs-site', 'scripts/docs-site.mjs', 'test/docs-site.test.mjs', '.github/workflows/docs.yml'])
/** Files npm drops from a package: the packed template keeps them under these names and the generator restores them. */
export const DOTFILES = { '_dot_gitignore': '.gitignore', '_dot_npmrc': '.npmrc', '_dot_pnpm-lock.yaml': 'pnpm-lock.yaml' }

/** The argument list as `{ _: [positionals], flag: value }`; `--flag value` and `--flag=value`. */
export function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const eq = a.indexOf('=')
    if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1)
    else out[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true
  }
  return out
}

/** Errors carry a `code` so another front end (the CLI) can word them its own way. */
const fail = (msg, code) => { throw Object.assign(new Error(msg), { code }) }
export const titleOf = slug => slug.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ')
const yamlStr = s => JSON.stringify(String(s))
const jsStr = s => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

const platformVersion = () => JSON.parse(readFileSync(join(ROOT, 'packages/core/package.json'), 'utf8')).version

/** Relative imports of a test file (static, re-export and dynamic), as written. */
const relativeImports = src => [...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)].map(m => m[1])
/** Quoted paths that start at a top-level folder: a test reading them from the repository root. */
const rootPaths = src => [...src.matchAll(/['"`]((?:apps|blueprints|evals|scripts|docs|config|brand|bench|packages|plugins|profiles|test|data)\/[^'"`\s$\\]*)['"`]/g)].map(m => m[1])

/**
 * Drop the copied tests that are about the platform's own product: those that read
 * a file the product does not have (`blueprints/agentpress.yaml`, `apps/site`,
 * `evals/agentpress.evals.yaml`) or import a module that was not copied. Repeats
 * until what is left only depends on what is left.
 * @returns {string[]} the tests removed
 */
function pruneTests(dir) {
  const testDir = join(dir, 'test')
  const dropped = []
  for (let again = true; again;) {
    again = false
    for (const f of readdirSync(testDir).filter(f => /\.m?js$/.test(f))) {
      const src = readFileSync(join(testDir, f), 'utf8')
      const missing = relativeImports(src).some(spec => !existsSync(resolve(testDir, spec))) || rootPaths(src).some(p => !existsSync(join(dir, p.replace(/\/$/, ''))))
      if (!missing) continue
      rmSync(join(testDir, f))
      dropped.push(f)
      again = true
    }
  }
  return dropped
}

/** Starter texts of the product's own client, in each language. */
const STARTER = {
  'pt-BR': {
    persona: n => `Você é o assistente de ${n}. Seja breve, cordial e honesto: se não souber, diga que vai chamar uma pessoa.`,
    agentSlug: 'atendimento', agent: 'Atendimento', description: n => `Dúvidas gerais sobre ${n}.`,
    instructions: 'Responda com base na base de conhecimento. Se a resposta não estiver lá, diga isso.',
    welcome: n => `Oi! Eu sou o assistente de ${n}. Como posso ajudar?`,
    about: n => `Sobre ${n}`, text: n => `Descreva aqui o que ${n} faz, para quem e como falar com uma pessoa.`,
  },
  en: {
    persona: n => `You are the assistant of ${n}. Be brief, friendly and honest: if you do not know, say you will bring in a person.`,
    agentSlug: 'support', agent: 'Support', description: n => `General questions about ${n}.`,
    instructions: 'Answer from the knowledge base. If the answer is not there, say so.',
    welcome: n => `Hi! I am the assistant of ${n}. How can I help?`,
    about: n => `About ${n}`, text: n => `Describe here what ${n} does, for whom, and how to reach a person.`,
  },
  es: {
    persona: n => `Eres el asistente de ${n}. Sé breve, cordial y honesto: si no sabes, di que vas a llamar a una persona.`,
    agentSlug: 'atencion', agent: 'Atención', description: n => `Dudas generales sobre ${n}.`,
    instructions: 'Responde con base en la base de conocimiento. Si la respuesta no está ahí, dilo.',
    welcome: n => `¡Hola! Soy el asistente de ${n}. ¿En qué puedo ayudar?`,
    about: n => `Sobre ${n}`, text: n => `Describe aquí qué hace ${n}, para quién y cómo hablar con una persona.`,
  },
}

export const starterBlueprint = ({ name, slug, language }) => {
  const t = STARTER[language]
  return `# The product's own client: managed, so this file is the source of truth for it on every deploy
# (bump \`version\` to apply it again). Format: docs/blueprints.md
format: 1
slug: ${slug}
managed: true
version: 1
spec:
  name: ${yamlStr(name)}
  language: ${language}
  persona: ${yamlStr(t.persona(name))}
  agents:
    - slug: ${t.agentSlug}
      name: ${yamlStr(t.agent)}
      description: ${yamlStr(t.description(name))}
      instructions: ${yamlStr(t.instructions)}
      tools: [knowledge_search]
  theme:
    title: ${yamlStr(name)}
    welcome: ${yamlStr(t.welcome(name))}
knowledge:
  - title: ${yamlStr(t.about(name))}
    text: ${yamlStr(`# ${t.about(name)}\n${t.text(name)}\n`)}
`
}

const readme = ({ name, slug, starter = true }) => `# ${name}

A product on the AgentPress platform: multi-client AI agents, Studio and chat, on Postgres.
Its identity is \`config/product.yaml\`; ${starter ? `its own client is \`blueprints/${slug}.yaml\`` : 'it starts with no client: create them in Studio (Novo cliente)'}.

\`\`\`bash
pnpm install
docker compose up -d postgres   # or let \`pnpm dev\` start it
pnpm dev                        # Studio at /press/studio/, chat at /c/${slug}
pnpm test
\`\`\`

${starter ? `- Edit \`blueprints/${slug}.yaml\` and bump its \`version\` to apply it on the next boot.\n` : `- A client the repository owns: \`npx agentpress-core blueprint <slug>\` writes \`blueprints/<slug>.yaml\`.\n`}- Client templates go in \`blueprints/examples/\` (not loaded at boot; import them in Studio).
- A new capability: \`pnpm create:plugin <id> --name "Nome"\`.
- A landing page is optional: add \`apps/site/\` (with an \`index.html\`) and it is served at \`/\`.
  Without it, \`/\` redirects to Studio.
- The platform release this was generated from is in \`package.json\` (\`agentpress.platform\`).
  Guides: \`docs/\`.
- Working with a coding agent (Claude Code, Cursor, Codex): it reads \`AGENTS.md\` and the skills in
  \`.claude/skills/\`. Ask it to set the assistant up for your business.
`

/** Instructions for the coding agents a product's owner opens it with (AGENTS.md; CLAUDE.md imports it). */
export const agentsMd = ({ name, slug, starter = true }) => `# AGENTS.md

Instructions for AI coding agents working on ${name}, a product on the AgentPress platform.
The person you work with may not be a developer: explain in plain words, run the commands
yourself, and check before you say something works.

## Skills

Read the one that fits before you start. Claude Code loads them on its own; other agents read the file.

| Task | Read |
|---|---|
| install, start, stop, add the AI key, fix "it does not open" | \`.claude/skills/agentpress-setup/SKILL.md\` |
| make the assistant the owner's own: interview, blueprint, documents, plugins, evals, website | \`.claude/skills/agentpress-integrate/SKILL.md\` |
| check everything and report, changing nothing | \`.claude/agents/agentpress-checker.md\` |

## Commands

\`\`\`bash
pnpm dev                          # run: Studio at http://127.0.0.1:8787/press/studio/, chat at /c/${slug}
pnpm offline                      # run with no AI key
npx agentpress-core doctor        # what is missing, with the fix
npx agentpress-core check         # source files, config and blueprints
pnpm test                         # needs the local Postgres (press_test database)
\`\`\`

## Where things are

- \`config/product.yaml\`: name, language, time zone, and \`home\` (the product's own client).
${starter ? `- \`blueprints/${slug}.yaml\`: that client (persona, agents, theme, knowledge). Managed: bump\n  \`version\` to apply it on the next start. Format: \`docs/blueprints.md\`.\n` : `- \`blueprints/\`: empty at first (the clients were created in Studio). \`npx agentpress-core blueprint <slug>\`\n  writes one the repository owns. Format: \`docs/blueprints.md\`.\n`}- \`plugins/\`: capabilities. New ones follow \`docs/extending/README.md\` and
  \`test/architecture.test.mjs\`.
- \`.env\`: keys and the database URL. Git-ignored.

## Never

- Never ask for, print, paste or commit a key, password, token, \`.env\` or \`data/\`. The owner types
  keys into \`.env\` or into Studio fields marked secret.
- Never invent business facts (prices, hours, policies) for the assistant. Ask the owner.
- Never put real customer data in a blueprint, eval, test or doc. Use \`example.com\` or \`.test\`.
- Never weaken a check to make it pass: the architecture test, egress, the guard, rate limits.
- Never set \`PRESS_DEMO=1\` or \`PRESS_AUTH_DISABLED\` outside this computer.
- Never delete data (\`docker compose down -v\`, dropping a database) without the owner's yes.
- Never edit \`packages/core/\` to change a client: use the blueprint, Studio or a plugin.
  Platform updates: \`docs/product.md\` (Taking platform updates).
`

/**
 * Create a product from this checkout.
 * @param {{ target: string, name?: string, slug?: string, language?: string, preset?: string, plugins?: string[], timezone?: string, starter?: boolean }} opts
 *   starter: false starts with no client (no blueprints/<slug>.yaml): every client is created in Studio
 * @returns {{ dir: string, name: string, slug: string, dropped: string[], plugins: string[] }}
 */
export function createProduct({ target, name, slug, language = 'pt-BR', preset = 'support', plugins = [], timezone, starter = true }) {
  if (!target) fail('informe a pasta do novo produto: pnpm create:product ../loja-ia --name "Loja IA" --slug loja-ia', 'no-target')
  const dir = resolve(String(target))
  slug = String(slug ?? basename(dir)).trim()
  if (!PRODUCT_SLUG.test(slug)) fail(`slug inválido: ${slug}. Use letras minúsculas, números e hífen (2 a 41 caracteres), começando por letra ou número.`, 'bad-slug')
  name = String(name ?? titleOf(slug)).trim()
  if (!LANGUAGES.includes(language)) fail(`--language: um de ${LANGUAGES.join(', ')}`, 'bad-language')
  if (!name || name.length > 60) fail('--name: texto de 1 a 60 caracteres', 'bad-name')
  if (timezone !== undefined && !validTimezone(timezone)) fail(`--timezone: fuso IANA inválido: ${timezone}`, 'bad-timezone')
  const keep = new Set(pluginSet({ preset, plugins }))
  if (dir === ROOT || dir.startsWith(ROOT + sep)) fail('a pasta de destino não pode ficar dentro deste repositório', 'inside-repo')
  if (ROOT.startsWith(dir + sep)) fail('a pasta de destino contém este repositório', 'contains-repo')
  if (existsSync(dir) && (!statSync(dir).isDirectory() || readdirSync(dir).length)) fail(`${dir} já existe e não está vazia`, 'not-empty')
  mkdirSync(dir, { recursive: true })

  const packed = Object.fromEntries(Object.entries(DOTFILES).map(([k, v]) => [v, k]))
  for (const rel of COPY) {
    // In the packed template the files npm drops carry another name (DOTFILES).
    const src = existsSync(join(ROOT, rel)) ? join(ROOT, rel) : join(ROOT, dirname(rel), packed[basename(rel)] ?? basename(rel))
    if (!existsSync(src)) continue
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    cpSync(src, join(dir, rel), { recursive: true, dereference: true, filter: p => !NEVER(basename(p)) && !OWN.has(relative(ROOT, p).split(sep).join('/')) && pluginKept(relative(ROOT, p), keep) })
  }
  restoreDotfiles(dir)
  // identity
  writeFileSync(join(dir, 'config/product.yaml'), `# The product this repository builds. Read once at boot (packages/core/src/product.js).
name: ${yamlStr(name)}   # shown in Studio (title and login), in messages and in the brand-import user agent
home: ${slug}   # slug of the product's own client: blueprints/${slug}.yaml
service: ${slug}   # machine name: log service, admin e-mail domain of a new database
language: ${language}   # pt-BR, en or es: the default of new clients and of Studio
${timezone ? `timezone: ${timezone}   # IANA time zone: business hours, meetings and dates\n` : ''}`)
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const { bench: _bench, 'docs:site': _docsSite, ...scripts } = pkg.scripts
  // The product is its owner's: not this repository's licence, address or issue tracker.
  const { license: _license, repository: _repository, homepage: _homepage, bugs: _bugs, ...own } = pkg
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...own, name: slug, version: '0.1.0', description: `${name}: AI agents on the AgentPress platform`, scripts, agentpress: { platform: platformVersion(), preset, plugins: [...keep] } }, null, 2) + '\n')
  const compose = join(dir, 'docker-compose.yml')
  if (existsSync(compose)) writeFileSync(compose, readFileSync(compose, 'utf8').replace(/^name: .*$/m, `name: ${slug}`))

  // content
  mkdirSync(join(dir, 'blueprints/examples'), { recursive: true })
  writeFileSync(join(dir, 'blueprints/examples/.gitkeep'), '')
  if (starter) writeFileSync(join(dir, `blueprints/${slug}.yaml`), starterBlueprint({ name, slug, language }))
  writeFileSync(join(dir, 'README.md'), readme({ name, slug, starter }))
  writeFileSync(join(dir, 'AGENTS.md'), agentsMd({ name, slug, starter }))
  writeFileSync(join(dir, 'CLAUDE.md'), '@AGENTS.md\n')
  // Last: the product's own folders now exist, so a test that reads them stays.
  const dropped = pruneTests(dir)
  return { dir, name, slug, dropped, plugins: [...keep] }
}

export const validTimezone = tz => { try { new Intl.DateTimeFormat(undefined, { timeZone: String(tz) }); return /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(String(tz)) } catch { return false } }
/** False for a file inside a plugin folder that is not in `keep` (the template always stays). */
const pluginKept = (rel, keep) => { const m = /^plugins\/([^/]+)/.exec(rel.split(sep).join('/')); return !m || m[1].startsWith('_') || keep.has(m[1]) }

/**
 * Copy shipped plugins (and what they need) into a project, with the platform tests that
 * were left out because those plugins were missing.
 * @returns {{ added: string[], present: string[], tests: string[] }}
 */
export function addPlugins({ ids, root, source = ROOT }) {
  if (!ids?.length) fail('informe o plugin', 'no-id')
  const shipped = shippedPlugins(source)
  const unknown = ids.filter(id => !shipped.includes(id))
  if (unknown.length) fail(`plugin desconhecido: ${unknown.join(', ')}`, 'bad-plugins')
  const need = new Set(ids)
  for (let again = true; again;) { again = false; for (const id of [...need]) for (const d of PLUGIN_DEPS[id] ?? []) if (!need.has(d)) { need.add(d); again = true } }
  const added = [], present = []
  for (const id of need) {
    const dst = join(root, 'plugins', id)
    if (existsSync(dst)) { present.push(id); continue }
    cpSync(join(source, 'plugins', id), dst, { recursive: true, dereference: true, filter: p => !NEVER(basename(p)) })
    added.push(id)
  }
  const tests = []
  const srcTests = join(source, 'test')
  if (existsSync(srcTests)) for (const f of readdirSync(srcTests).filter(f => /\.m?js$/.test(f) && !existsSync(join(root, 'test', f)) && !OWN.has(`test/${f}`))) {
    const src = readFileSync(join(srcTests, f), 'utf8')
    if (!added.some(id => new RegExp(`plugins/${id}\\b`).test(src))) continue
    const ok = relativeImports(src).every(spec => existsSync(resolve(root, 'test', spec))) && rootPaths(src).every(q => existsSync(join(root, q.replace(/\/$/, ''))))
    if (!ok) continue
    cpSync(join(srcTests, f), join(root, 'test', f)); tests.push(f)
  }
  return { added, present, tests }
}

/** Give the files npm would drop their real names back. */
export function restoreDotfiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile() && DOTFILES[e.name]) renameSync(join(e.parentPath, e.name), join(e.parentPath, DOTFILES[e.name]))
  }
}

/**
 * Write the platform files a product is made of into `dest` (the CLI package ships this
 * as its `template/`): the same copy `createProduct` makes, tests that cannot survive
 * in a product already dropped, and the files npm would drop under other names.
 */
export function stageTemplate(dest) {
  dest = resolve(dest)
  if (dest === ROOT || ROOT.startsWith(dest + sep)) fail('stage: destino inválido', 'bad-dest')
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  for (const rel of [...COPY, 'package.json']) {
    const src = join(ROOT, rel)
    if (!existsSync(src)) continue
    mkdirSync(dirname(join(dest, rel)), { recursive: true })
    cpSync(src, join(dest, rel), { recursive: true, dereference: true, filter: p => !NEVER(basename(p)) && !OWN.has(relative(ROOT, p).split(sep).join('/')) })
  }
  // A product has these folders by the time its tests run (see createProduct).
  mkdirSync(join(dest, 'blueprints/examples'), { recursive: true })
  pruneTests(dest)
  rmSync(join(dest, 'blueprints'), { recursive: true, force: true })
  const inv = {}
  for (const [k, v] of Object.entries(DOTFILES)) inv[v] = k
  for (const e of readdirSync(dest, { withFileTypes: true, recursive: true })) {
    if (e.isFile() && inv[e.name]) renameSync(join(e.parentPath, e.name), join(e.parentPath, inv[e.name]))
  }
  return dest
}

/**
 * Create a plugin from plugins/_template.
 * @param {{ id: string, name?: string }} opts
 * @returns {{ dir: string, id: string, name: string }}
 */
export function createPlugin({ id, name, root = ROOT }) {
  if (!id) fail('informe o id do plugin: pnpm create:plugin loyalty --name "Fidelidade"', 'no-id')
  id = String(id)
  if (!PLUGIN_ID.test(id)) fail(`id inválido: ${id}. Use letras minúsculas, números e _ (2 a 40 caracteres), começando por letra.`, 'bad-id')
  name = String(name ?? titleOf(id.replace(/_/g, '-'))).trim()
  if (!name || name.length > 80) fail('--name: texto de 1 a 80 caracteres', 'bad-name')
  const dir = join(root, 'plugins', id)
  if (existsSync(dir)) fail(`plugins/${id} já existe`, 'exists')
  // The core never names a plugin (test/architecture.test.mjs): an id that is already one of its words would break that rule.
  const core = join(root, 'packages/core/src')
  for (const f of readdirSync(core).filter(f => /\.c?js$/.test(f))) {
    const src = readFileSync(join(core, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const rx = id.includes('_') ? new RegExp(`(?<![\\w-])${id}(?![\\w-])`) : new RegExp(`['"\`]${id}['"\`]`)
    if (rx.test(src)) fail(`o id ${id} já aparece em packages/core/src/${f}: escolha outro`, 'core-word')
  }
  const template = readFileSync(join(root, 'plugins/_template/index.js'), 'utf8')
  const out = template
    .replace(/^\/\/ Starter for a new plugin[^\n]*\n\/\/ folder to plugins[^\n]*\n/, `// ${name}. Guide: docs/plugins.md\n`)
    .replace("id: 'my_plugin'", `id: ${jsStr(id)}`)
    .replace("name: 'Meu plugin'", `name: ${jsStr(name)}`)
    .replaceAll('my_plugin_', `${id}_`)
  if (out.includes('my_plugin')) fail('plugins/_template/index.js mudou: ajuste scripts/create.mjs', 'template-changed')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.js'), out)
  return { dir, id, name }
}

function main(argv) {
  const [kind, ...rest] = argv
  const a = parseArgs(rest)
  try {
    if (kind === 'product') {
      const r = createProduct({ target: a._[0], name: a.name === true ? undefined : a.name, slug: a.slug === true ? undefined : a.slug, language: a.language === true ? undefined : a.language, preset: a.preset === true ? undefined : a.preset, plugins: typeof a.plugins === 'string' ? a.plugins.split(',').filter(Boolean) : [], timezone: a.timezone === true ? undefined : a.timezone })
      const rel = relative(process.cwd(), r.dir) || '.'
      console.log(`\nCriado ${r.name} em ${r.dir} (plugins: ${r.plugins.join(', ')})${r.dropped.length ? `\n  (testes do conteúdo do AgentPress deixados de fora: ${r.dropped.join(', ')})` : ''}

Próximos passos:
  cd ${rel}
  git init                        # o histórico do produto é só dele
  pnpm install
  docker compose up -d postgres   # ou deixe o \`pnpm dev\` subir
  pnpm dev                        # Studio em /press/studio/, chat em /c/${r.slug}
  pnpm test

Edite blueprints/${r.slug}.yaml (e suba o version para aplicar no próximo boot) e config/product.yaml.
`)
    } else if (kind === 'plugin') {
      const r = createPlugin({ id: a._[0], name: a.name === true ? undefined : a.name })
      console.log(`\nCriado plugins/${r.id}/index.js (${r.name}).\n  Edite as ferramentas e as permissões, depois: pnpm test (test/architecture.test.mjs confere as regras)\n  Guia: docs/plugins.md\n`)
    } else {
      console.error('uso:\n  pnpm create:product <pasta> --name "Nome" --slug nome\n  pnpm create:plugin <id> --name "Nome"')
      process.exit(kind ? 2 : 0)
    }
  } catch (e) {
    console.error(`erro: ${e.message}`)
    process.exit(1)
  }
}

// Used to validate the starter blueprint in tests without spawning anything.
export const coreRequire = createRequire(join(ROOT, 'packages/core/package.json'))

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main(process.argv.slice(2))
