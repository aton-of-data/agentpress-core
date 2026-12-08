// The structural rules of docs/architecture.md, as code. An exception is a line in a
// list here, with its reason: adding one is a decision somebody reviews.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { KNOWLEDGE_TOOL } from '../packages/core/src/policy.js'

const CORE = 'packages/core/src'
// Paid plugins in ee/ follow the same rules: they are plugins, under another licence.
const DIRS = ['plugins', 'ee'].filter(d => existsSync(d))
const folders = DIRS.flatMap(dir => readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => ({ dir, id: d.name })))
const ids = folders.map(f => f.id)
const read = file => readFileSync(file, 'utf8')
/** Code without comments, so a rule never trips on prose. */
const code = file => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const plugins = folders.flatMap(({ dir, id }) => readdirSync(join(dir, id), { recursive: true }).filter(f => /\.m?js$/.test(f)).map(f => ({ id, file: join(dir, id, f), src: code(join(dir, id, f)) })))
const core = readdirSync(CORE).filter(f => /\.c?js$/.test(f)).map(f => ({ name: f, src: code(join(CORE, f)) }))
const importsOf = src => [...src.matchAll(/^\s*(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]/gm)].map(m => m[1] ?? m[2] ?? m[3])
const bad = []
const done = () => { const list = bad.splice(0); assert.deepEqual(list, []) }

test('a plugin imports the SDK, its own files and Node, nothing else', () => {
  for (const { file, src } of plugins) for (const from of importsOf(src)) {
    if (!from.startsWith('node:') && !/^\.\/[\w-]+\.js$/.test(from) && from !== '../../packages/core/src/sdk.js') bad.push(`${file}: ${from}`)
  }
  done()
})

test('a plugin reads only its own settings, secrets, storage and account', () => {
  for (const { id, file, src } of plugins) {
    for (const m of src.matchAll(/\b(?:settingsFor|connectionToken|kvGet|kvSet|pluginFetch|getTenantPlugin|getPluginGlobal)\([^'"`()]*['"`](\w+)['"`]/g)) {
      if (m[1] !== id) bad.push(`${file}: ${m[0]}`)
    }
  }
  done()
})

test('plugin traffic passes the egress check, and plugins never write SQL', () => {
  for (const { file, src } of plugins) {
    for (const m of src.matchAll(/(?<![.\w])fetch\(|(?:=|\?\?|\|\|)\s*fetch\b(?!\w)|\bglobalThis\.fetch|\bguardedFetch\b|\bpress_[a-z_]+\s*(?:WHERE|SET|\()/g)) bad.push(`${file}: ${m[0]}`)
  }
  done()
})

const defs = await Promise.all(folders.map(async ({ dir, id }) => [id, (await import(`../${dir}/${id}/index.js`)).default.pressPlugin]))
test('tool names carry the plugin id: they share one namespace', () => {
  for (const [id, def] of defs) {
    if (id !== '_template') assert.equal(def.id, id)
    for (const t of def.tools ?? []) if (!t.name.startsWith(`${def.id}_`)) bad.push(`${id}: ${t.name}`)
  }
  done()
})

test('the core does not import or name a plugin, its tools or its card fields', () => {
  // Also plain words of the core's own vocabulary (a permission section, a service).
  const words = new Set(['knowledge', 'observability'])
  const tools = defs.flatMap(([, d]) => (d.tools ?? []).flatMap(t => [t.name, ...(t.formerly ?? [])])).filter(n => n.includes('_'))
  for (const { name, src } of core) {
    for (const from of importsOf(src)) if (/plugins\/|apps\/|(^|\/)ee\//.test(from)) bad.push(`${name}: ${from}`)
    for (const id of ids) {
      // `http_tools` is no ordinary word, quoted or not; `meetings` is, unless quoted.
      const rx = id.includes('_') ? new RegExp(`(?<![\\w-])${id}(?![\\w-])`) : new RegExp(`['"\`]${id}['"\`]`)
      if (!words.has(id) && rx.test(src)) bad.push(`${name}: ${id}`)
    }
    for (const t of tools) if (new RegExp(`(?<!\\w)${t}(?!\\w)`).test(src) && !(name === 'policy.js' && t === KNOWLEDGE_TOOL)) bad.push(`${name}: ${t}`)
    for (const m of src.matchAll(/\b(?:callApproved|allowCall|gmailThreadId|intentQuote)\b|thread\??\.hold\b/g)) bad.push(`${name}: ${m[0]}`)
  }
  done()
})
