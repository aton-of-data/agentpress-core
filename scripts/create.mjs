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
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

export const PRODUCT_SLUG = /^[a-z0-9][a-z0-9-]{1,40}$/
export const LANGUAGES = ['pt-BR', 'en', 'es']
export const PLUGIN_ID = /^[a-z][a-z0-9_]{1,39}$/

/** What a product takes from the platform. Everything else stays here. */
const COPY = [
  'packages', 'plugins', 'locales', 'profiles/press', 'apps/studio', 'apps/web', 'config', 'scripts', 'test', 'docs', 'evals/run.mjs',
  'docker-compose.yml', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.nvmrc', '.npmrc', '.gitignore', '.env.example', '.vercelignore',
  'vercel.json', 'CONTRIBUTING.md', 'SECURITY.md', '.github/workflows',
]
/** Never copied, at any depth: secrets, state, installs, output and generated files. */
const NEVER = name => name === 'node_modules' || name === '.DS_Store' || name === 'cordis.yml' || name === 'results' || /^\.env(?!\.example$)/.test(name) || /^data(-|$)/.test(name) || /\.log$/.test(name)
/** Parts of the platform that are the AgentPress product's own content. */
const OWN = new Set(['scripts/site'])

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

const fail = msg => { throw new Error(msg) }
const titleOf = slug => slug.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ')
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
    agent: 'Atendimento', description: n => `Dúvidas gerais sobre ${n}.`,
    instructions: 'Responda com base na base de conhecimento. Se a resposta não estiver lá, diga isso.',
    welcome: n => `Oi! Eu sou o assistente de ${n}. Como posso ajudar?`,
    about: n => `Sobre ${n}`, text: n => `Descreva aqui o que ${n} faz, para quem e como falar com uma pessoa.`,
  },
  en: {
    persona: n => `You are the assistant of ${n}. Be brief, friendly and honest: if you do not know, say you will bring in a person.`,
    agent: 'Support', description: n => `General questions about ${n}.`,
    instructions: 'Answer from the knowledge base. If the answer is not there, say so.',
    welcome: n => `Hi! I am the assistant of ${n}. How can I help?`,
    about: n => `About ${n}`, text: n => `Describe here what ${n} does, for whom, and how to reach a person.`,
  },
  es: {
    persona: n => `Eres el asistente de ${n}. Sé breve, cordial y honesto: si no sabes, di que vas a llamar a una persona.`,
    agent: 'Atención', description: n => `Dudas generales sobre ${n}.`,
    instructions: 'Responde con base en la base de conocimiento. Si la respuesta no está ahí, dilo.',
    welcome: n => `¡Hola! Soy el asistente de ${n}. ¿En qué puedo ayudar?`,
    about: n => `Sobre ${n}`, text: n => `Describe aquí qué hace ${n}, para quién y cómo hablar con una persona.`,
  },
}

const starterBlueprint = ({ name, slug, language }) => {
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
    - slug: atendimento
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

const readme = ({ name, slug }) => `# ${name}

A product on the AgentPress platform: multi-client AI agents, Studio and chat, on Postgres.
Its identity is \`config/product.yaml\`; its own client is \`blueprints/${slug}.yaml\`.

\`\`\`bash
pnpm install
docker compose up -d postgres   # or let \`pnpm dev\` start it
pnpm dev                        # Studio at /press/studio/, chat at /c/${slug}
pnpm test
\`\`\`

- Edit \`blueprints/${slug}.yaml\` and bump its \`version\` to apply it on the next boot.
- Client templates go in \`blueprints/examples/\` (not loaded at boot; import them in Studio).
- A new capability: \`pnpm create:plugin <id> --name "Nome"\`.
- A landing page is optional: add \`apps/site/\` (with an \`index.html\`) and it is served at \`/\`.
  Without it, \`/\` redirects to Studio.
- The platform release this was generated from is in \`package.json\` (\`agentpress.platform\`).
  Guides: \`docs/\`.
`

/**
 * Create a product from this checkout.
 * @param {{ target: string, name?: string, slug?: string, language?: string }} opts
 * @returns {{ dir: string, name: string, slug: string, dropped: string[] }}
 */
export function createProduct({ target, name, slug, language = 'pt-BR' }) {
  if (!target) fail('informe a pasta do novo produto: pnpm create:product ../loja-ia --name "Loja IA" --slug loja-ia')
  const dir = resolve(String(target))
  slug = String(slug ?? basename(dir)).trim()
  if (!PRODUCT_SLUG.test(slug)) fail(`slug inválido: ${slug}. Use letras minúsculas, números e hífen (2 a 41 caracteres), começando por letra ou número.`)
  name = String(name ?? titleOf(slug)).trim()
  if (!LANGUAGES.includes(language)) fail(`--language: um de ${LANGUAGES.join(', ')}`)
  if (!name || name.length > 60) fail('--name: texto de 1 a 60 caracteres')
  if (dir === ROOT || dir.startsWith(ROOT + sep)) fail('a pasta de destino não pode ficar dentro deste repositório')
  if (ROOT.startsWith(dir + sep)) fail('a pasta de destino contém este repositório')
  if (existsSync(dir) && (!statSync(dir).isDirectory() || readdirSync(dir).length)) fail(`${dir} já existe e não está vazia`)
  mkdirSync(dir, { recursive: true })

  for (const rel of COPY) {
    const src = join(ROOT, rel)
    if (!existsSync(src)) continue
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    cpSync(src, join(dir, rel), { recursive: true, dereference: true, filter: p => !NEVER(basename(p)) && !OWN.has(relative(ROOT, p).split(sep).join('/')) })
  }
  // identity
  writeFileSync(join(dir, 'config/product.yaml'), `# The product this repository builds. Read once at boot (packages/core/src/product.js).
name: ${yamlStr(name)}   # shown in Studio (title and login), in messages and in the brand-import user agent
home: ${slug}   # slug of the product's own client: blueprints/${slug}.yaml
service: ${slug}   # machine name: log service, admin e-mail domain of a new database
language: ${language}   # pt-BR, en or es: the default of new clients and of Studio
`)
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const { bench: _bench, ...scripts } = pkg.scripts
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...pkg, name: slug, version: '0.1.0', description: `${name}: AI agents on the AgentPress platform`, scripts, agentpress: { platform: platformVersion() } }, null, 2) + '\n')
  const compose = join(dir, 'docker-compose.yml')
  if (existsSync(compose)) writeFileSync(compose, readFileSync(compose, 'utf8').replace(/^name: .*$/m, `name: ${slug}`))

  // content
  mkdirSync(join(dir, 'blueprints/examples'), { recursive: true })
  writeFileSync(join(dir, 'blueprints/examples/.gitkeep'), '')
  writeFileSync(join(dir, `blueprints/${slug}.yaml`), starterBlueprint({ name, slug, language }))
  writeFileSync(join(dir, 'README.md'), readme({ name, slug }))
  // Last: the product's own folders now exist, so a test that reads them stays.
  const dropped = pruneTests(dir)
  return { dir, name, slug, dropped }
}

/**
 * Create a plugin from plugins/_template.
 * @param {{ id: string, name?: string }} opts
 * @returns {{ dir: string, id: string, name: string }}
 */
export function createPlugin({ id, name }) {
  if (!id) fail('informe o id do plugin: pnpm create:plugin loyalty --name "Fidelidade"')
  id = String(id)
  if (!PLUGIN_ID.test(id)) fail(`id inválido: ${id}. Use letras minúsculas, números e _ (2 a 40 caracteres), começando por letra.`)
  name = String(name ?? titleOf(id.replace(/_/g, '-'))).trim()
  if (!name || name.length > 80) fail('--name: texto de 1 a 80 caracteres')
  const dir = join(ROOT, 'plugins', id)
  if (existsSync(dir)) fail(`plugins/${id} já existe`)
  // The core never names a plugin (test/architecture.test.mjs): an id that is already one of its words would break that rule.
  const core = join(ROOT, 'packages/core/src')
  for (const f of readdirSync(core).filter(f => /\.c?js$/.test(f))) {
    const src = readFileSync(join(core, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const rx = id.includes('_') ? new RegExp(`(?<![\\w-])${id}(?![\\w-])`) : new RegExp(`['"\`]${id}['"\`]`)
    if (rx.test(src)) fail(`o id ${id} já aparece em packages/core/src/${f}: escolha outro`)
  }
  const template = readFileSync(join(ROOT, 'plugins/_template/index.js'), 'utf8')
  const out = template
    .replace(/^\/\/ Starter for a new plugin[^\n]*\n\/\/ folder to plugins[^\n]*\n/, `// ${name}. Guide: docs/plugins.md\n`)
    .replace("id: 'my_plugin'", `id: ${jsStr(id)}`)
    .replace("name: 'Meu plugin'", `name: ${jsStr(name)}`)
    .replaceAll('my_plugin_', `${id}_`)
  if (out.includes('my_plugin')) fail('plugins/_template/index.js mudou: ajuste scripts/create.mjs')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.js'), out)
  return { dir, id, name }
}

function main(argv) {
  const [kind, ...rest] = argv
  const a = parseArgs(rest)
  try {
    if (kind === 'product') {
      const r = createProduct({ target: a._[0], name: a.name === true ? undefined : a.name, slug: a.slug === true ? undefined : a.slug, language: a.language === true ? undefined : a.language })
      const rel = relative(process.cwd(), r.dir) || '.'
      console.log(`\nCriado ${r.name} em ${r.dir}${r.dropped.length ? `\n  (testes do conteúdo do AgentPress deixados de fora: ${r.dropped.join(', ')})` : ''}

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
