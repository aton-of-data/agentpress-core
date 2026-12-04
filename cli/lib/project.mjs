// Finding and reading a project: nothing here prints a secret value.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** Provider id → the variable that holds its key (config/providers.yaml names the same ones). */
export const PROVIDERS = {
  deepseek: { key: 'DEEPSEEK_API_KEY', label: 'DeepSeek' },
  anthropic: { key: 'ANTHROPIC_API_KEY', label: 'Anthropic' },
  openai: { key: 'OPENAI_API_KEY', label: 'OpenAI' },
  gemini: { key: 'GEMINI_API_KEY', label: 'Gemini' },
  openrouter: { key: 'OPENROUTER_API_KEY', label: 'OpenRouter' },
  local: { key: 'LOCAL_LLM_API_KEY', label: 'Local (OpenAI-compatible)', extra: ['LOCAL_LLM_BASE_URL', 'LOCAL_LLM_MODEL'] },
}
export const PROVIDER_IDS = [...Object.keys(PROVIDERS), 'none']

export const isProject = dir => existsSync(join(dir, 'config/product.yaml')) && existsSync(join(dir, 'packages/core/src'))

/** The project folder at or above `from`, or null. */
export function findProject(from = process.cwd()) {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (isProject(dir)) return dir
    if (dirname(dir) === dir) return null
  }
}

/** `KEY=value` lines of a .env file as a Map (values kept for the caller, never printed). */
export function readEnvFile(file) {
  const vars = new Map()
  if (!existsSync(file)) return vars
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (m && !line.trimStart().startsWith('#')) vars.set(m[1], m[2].replace(/^(["'])(.*)\1$/, '$2'))
  }
  return vars
}

/** The environment as the app sees it: the process wins over .env (like process.loadEnvFile). */
export function effectiveEnv(root, env = process.env) {
  const merged = Object.fromEntries(readEnvFile(join(root, '.env')))
  for (const [k, v] of Object.entries(env)) if (v !== undefined && v !== '') merged[k] = v
  return merged
}

/** Names of the provider variables that hold a value. */
export const providersSet = vars => Object.entries(PROVIDERS).filter(([, p]) => vars[p.key]).map(([id, p]) => ({ id, name: p.key }))

const SLUG = /^[a-z0-9][a-z0-9-]{1,40}$/
export const validTimezone = tz => { try { new Intl.DateTimeFormat(undefined, { timeZone: String(tz) }); return true } catch { return false } }

/** config/product.yaml is flat: read it without a YAML parser (dependencies may not be installed). */
export function readProduct(root) {
  const file = join(root, 'config/product.yaml')
  if (!existsSync(file)) return { data: {}, problems: ['config/product.yaml not found'] }
  const data = {}, problems = []
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const m = /^([A-Za-z_]+):\s*(.*)$/.exec(line)
    if (!m) { problems.push(`cannot read line: ${line.slice(0, 40)}`); continue }
    let v = m[2]
    if (v.startsWith('"')) { try { v = JSON.parse(/^"(?:[^"\\]|\\.)*"/.exec(v)[0]) } catch { problems.push(`${m[1]}: bad quoted string`); continue } }
    else if (v.startsWith("'")) v = /^'((?:[^']|'')*)'/.exec(v)?.[1]?.replace(/''/g, "'") ?? v
    else v = v.replace(/\s+#.*$/, '').trim()
    data[m[1]] = v
  }
  const extra = Object.keys(data).filter(k => !['name', 'home', 'service', 'language', 'timezone'].includes(k))
  if (extra.length) problems.push(`unknown keys: ${extra.join(', ')}`)
  if (typeof data.name !== 'string' || !data.name.trim() || data.name.length > 60) problems.push('name: 1 to 60 characters')
  if (!SLUG.test(data.home ?? '')) problems.push('home: slug ([a-z0-9-], 2 to 41 characters)')
  if (!SLUG.test(data.service ?? '')) problems.push('service: machine name ([a-z0-9-], 2 to 41 characters)')
  if (data.language !== undefined && !['pt-BR', 'en', 'es'].includes(data.language)) problems.push('language: one of pt-BR, en, es')
  if (data.timezone !== undefined && !validTimezone(data.timezone)) problems.push('timezone: an IANA time zone such as America/Sao_Paulo')
  return { data, problems }
}

export const listPlugins = root => existsSync(join(root, 'plugins')) ? readdirSync(join(root, 'plugins'), { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('_') && existsSync(join(root, 'plugins', d.name, 'index.js'))).map(d => d.name).sort() : []
export const listBlueprints = root => existsSync(join(root, 'blueprints')) ? readdirSync(join(root, 'blueprints')).filter(f => f.endsWith('.yaml')).sort() : []
