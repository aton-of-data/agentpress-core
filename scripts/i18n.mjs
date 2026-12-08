#!/usr/bin/env node
// Texts to translate, read from the source. Portuguese in the code is the key.
//
//   pnpm i18n            write missing keys to locales/<locale>.missing.json and say how many
//   pnpm i18n --check    fail when a catalog lacks a text
//   pnpm i18n --prune    drop texts the code no longer has (a product with fewer plugins has some)
//
// Where a text comes from:
//   Studio and chat     text between tags and title/placeholder/aria-label in templates
//   core and plugins    errors people read, plugin names, settings labels and help
// `${…}` becomes {0}, {1}… An expression may be HTML of its own, so the pieces
// around it are keys too.
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'acorn'
import { isPattern, LOCALES, readCatalog, SOURCE } from '../packages/core/src/i18n.js'
import { htmlTokens } from '../packages/core/src/html.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const UI = ['apps/studio/app.js', 'apps/studio/observability.js', 'apps/studio/csv.js', 'apps/web/chat.js']
const PAGES = ['apps/studio/index.html', 'apps/web/chat.html']
const HOLE = /(\d+)/g
const ATTR = /\s(?:title|placeholder|aria-label|data-label)\s*=\s*"([^"]*)"/g
const ENTITY = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&times;': '×' }

const tidy = s => s.replace(/&[a-z]+;/g, e => ENTITY[e] ?? e).replace(/\s+/g, ' ').trim()
const words = s => (s.replace(/\{\d+\}/g, ' ').match(/\p{L}{2,}/gu) ?? [])
/** Text a person reads: not an id, a path, a selector or a unit. */
const readable = (s, sure) => {
  if (!words(s).length || s.length > 1500 || /^https?:|^\/[a-z]|^#|[{}]{2}|=>|\bvar\(--/.test(s)) return false
  if (sure) return true
  // A lower-case phrase, unlike a selector or a class list, has no punctuation of code.
  if (/^[a-z]{1,}(?: [a-z,]{1,}){2,}$/.test(s)) return true
  return (/\s/.test(s) && !/^[a-z0-9 _.:#>,[\]="()-]+$/.test(s)) || /[à-úÀ-Ú]/.test(s) || /^[A-ZÀ-Ú][\p{L}]{2,}$/u.test(s)
}

export function extract(root = ROOT) {
  const found = new Set()
  const add = (raw, sure) => {
    const whole = tidy(raw.replace(HOLE, (_, n) => `{${n}}`))
    // Renumber so the same sentence is the same key wherever its first hole was.
    let n = 0
    const key = whole.replace(/\{\d+\}/g, () => `{${n++}}`)
    if (n === 0) { if (readable(key, sure)) found.add(key); return }
    if (isPattern(key) && readable(key, sure)) found.add(key)
    for (const piece of raw.split(/\d+/)) { const p = tidy(piece); if (words(p).length && readable(p, true)) found.add(p) }
  }
  const html = raw => {
    if (!raw.includes('<')) return add(raw, false)
    for (const t of htmlTokens(raw, { skip: ['script', 'style', 'code', 'pre'] })) {
      if (t.text !== undefined) add(t.text, true)
      else for (const m of t.raw.matchAll(ATTR)) add(m[1], true)
    }
  }
  const flat = node => node.type === 'Literal' ? String(node.value) : node.type === 'TemplateLiteral'
    ? node.quasis.map((q, i) => q.value.cooked + (i < node.expressions.length ? `${i}` : '')).join('')
    : node.type === 'BinaryExpression' && node.operator === '+' ? flat(node.left) + flat(node.right) : '9'
  const walk = (node, visit, parents = []) => {
    if (!node || typeof node.type !== 'string') return
    visit(node, parents)
    for (const v of Object.values(node)) for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c.type === 'string') walk(c, visit, [...parents, node])
  }
  const ast = file => parse(readFileSync(file, 'utf8').replace(/^#!.*/, ''), { ecmaVersion: 'latest', sourceType: 'module' })

  for (const f of UI) {
    walk(ast(join(root, f)), (node, parents) => {
      const up = parents.at(-1)
      if (node.type === 'TemplateLiteral' && up?.type !== 'TaggedTemplateExpression') html(flat(node))
      if (node.type !== 'Literal' || typeof node.value !== 'string') return
      if (/^(Import|Export)/.test(up?.type ?? '') || (up?.type === 'Property' && up.key === node) || up?.type === 'MemberExpression') return
      if (up?.type === 'BinaryExpression' && /^[!=]==?$/.test(up.operator)) return
      if (up?.type === 'SwitchCase') return
      // A bare word chosen inside a template ("ativo" : "pausado") is text, not an id.
      let sure = false
      for (let i = parents.length - 1; i >= 0; i--) {
        if (parents[i].type === 'ConditionalExpression' || parents[i].type === 'LogicalExpression') continue
        // tr('nada esperando'): Studio translates it in code, so it is text however short.
        if (parents[i].type === 'CallExpression' && parents[i].callee?.name === 'tr') { sure = true; break }
        if (parents[i].type === 'TemplateLiteral') {
          const at = parents[i].expressions.indexOf(parents[i + 1] ?? node)
          const before = parents[i].quasis.slice(0, at + 1).map(q => q.value.cooked).join('')
          sure = before.lastIndexOf('>') >= before.lastIndexOf('<')
        }
        break
      }
      // The words of a label table: const LANE_LABEL = { … }.
      const table = parents.find(p => p.type === 'VariableDeclarator')?.id?.name
      if (up?.type === 'Property' && /^[A-Z_]+$/.test(table ?? '') && /LABEL|STAGE|STATUS|WORD|NAME|KIND/.test(table)) sure = true
      node.value.includes('<') ? html(node.value) : add(node.value, sure)
    })
  }
  for (const f of PAGES) html(readFileSync(join(root, f), 'utf8'))

  const server = ['packages/core/src', ...readdirSync(join(root, 'plugins')).filter(d => !/^[_.]/.test(d)).map(d => `plugins/${d}`)]
  const FIELDS = new Set(['name', 'description', 'label', 'help', 'category', 'error', 'report', 'heading', 'closing', 'title', 'text', 'notice'])
  for (const dir of server) for (const name of readdirSync(join(root, dir)).filter(f => f.endsWith('.js'))) {
    const own = dir.startsWith('plugins/')
    walk(ast(join(root, dir, name)), (node, parents) => {
      const isText = (node.type === 'Literal' && typeof node.value === 'string') || node.type === 'TemplateLiteral'
      if (!isText) return
      const up = parents.at(-1)
      const chain = parents.slice(-4).map(p => (p.type === 'NewExpression' || p.type === 'CallExpression' ? p.callee?.name ?? p.callee?.property?.name : undefined)).filter(Boolean)
      const thrown = chain.some(c => ['HttpError', 'Error', 'fail', 'deny', 'push', 't'].includes(c))
      const prop = [...parents].reverse().find(p => !['ConditionalExpression', 'LogicalExpression', 'BinaryExpression', 'TemplateLiteral'].includes(p.type))
      const field = prop?.type === 'Property' && prop.value !== undefined && FIELDS.has(prop.key?.name ?? prop.key?.value)
      // Tool texts are for the model, in the language the platform was written in.
      const forModel = parents.some(p => p.type === 'Property' && ['tools', 'parameters', 'evals'].includes(p.key?.name)) && !thrown && (prop?.key?.name !== 'error')
      // A constant a plugin's visitor reads: `const CLOSED = '…'` (translated where it is used, with ctx.t).
      const named = own && up?.type === 'VariableDeclarator' && /^[A-Z][A-Z_]+$/.test(up.id?.name ?? '')
      if (forModel || !(thrown || named || (own ? field : field || name === 'email.js'))) return
      if (up?.type === 'Property' && up.key === node) return
      const t = flat(node)
      if (!/[a-z_]+:[a-z]/.test(t) || /\s/.test(t)) t.includes('<') ? html(t) : add(t, false)
    })
  }
  return [...found].filter(k => k !== 'use strict').sort((a, b) => a.localeCompare(b, 'pt-BR'))
}

export function coverage(root = ROOT) {
  const keys = extract(root)
  const all = new Set(keys)
  return Object.keys(LOCALES).filter(l => l !== SOURCE).map(locale => {
    // Core and plugins together, as the host reads them (not the product's overrides).
    const catalog = Object.assign({}, readCatalog(join(root, 'locales', `${locale}.json`)), ...readdirSync(join(root, 'plugins')).map(id => readCatalog(join(root, 'plugins', id, 'locales', `${locale}.json`))))
    return { locale, total: keys.length, missing: keys.filter(k => !Object.hasOwn(catalog, k)), unused: Object.keys(catalog).filter(k => !all.has(k)) }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check')
  if (process.argv.includes('--prune')) for (const { locale, unused } of coverage()) {
    const own = join(ROOT, 'locales', `${locale}.json`)
    const gone = new Set(unused)
    writeFileSync(own, `${JSON.stringify(Object.fromEntries(Object.entries(readCatalog(own)).filter(([k]) => !gone.has(k))), null, 1)}\n`)
  }
  let bad = false
  for (const { locale, total, missing, unused } of coverage()) {
    console.log(`${locale}: ${total - missing.length}/${total} textos, ${missing.length} sem tradução, ${unused.length} sobrando`)
    const file = join(ROOT, 'locales', `${locale}.missing.json`)
    if (check) { for (const k of missing.slice(0, 20)) console.log(`  ${k}`); bad ||= missing.length > 0 } else if (missing.length) writeFileSync(file, `${JSON.stringify(Object.fromEntries(missing.map(k => [k, ''])), null, 1)}\n`)
    else if (existsSync(file)) rmSync(file)
    if (!check && missing.length) console.log(`  → ${relative(process.cwd(), file)}`)
  }
  process.exit(bad ? 1 : 0)
}
