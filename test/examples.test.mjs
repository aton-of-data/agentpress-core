// examples/plugins/<id>: small complete plugins that are not loaded. They must stay valid, follow the
// boundaries of docs/extending/ and keep a README and a test.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DIR = 'examples/plugins'
// A product generated from this platform may not carry the examples: then there is nothing to check.
const ids = existsSync(DIR) ? readdirSync(DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name) : []
/** Code without comments, so a rule never trips on prose. */
const code = file => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const importsOf = src => [...src.matchAll(/^\s*(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)].map(m => m[1] ?? m[2])

test('there are examples, with valid ids', { skip: !existsSync(DIR) && 'no examples in this checkout' }, () => {
  assert.ok(ids.length >= 2)
  for (const id of ids) assert.match(id, /^[a-z0-9_]{2,40}$/, id)
})

for (const id of ids) {
  test(`${id}: valid definition, prefixed tools, allowed imports, README and test`, async () => {
    const def = (await import(`../${DIR}/${id}/index.js`)).default.pressPlugin
    assert.equal(def.id, id)
    for (const t of def.tools ?? []) assert.ok(t.name.startsWith(`${id}_`), `${id}: tool ${t.name} needs the prefix ${id}_`)
    for (const f of readdirSync(join(DIR, id)).filter(f => f.endsWith('.js'))) {
      for (const from of importsOf(code(join(DIR, id, f)))) {
        // One level deeper than plugins/<id>/, so one more `../`. Copying the folder fixes it (examples/plugins/README.md).
        assert.ok(from.startsWith('node:') || /^\.\/[\w-]+\.js$/.test(from) || from === '../../../packages/core/src/sdk.js', `${id}/${f}: ${from}`)
      }
      const src = code(join(DIR, id, f))
      assert.doesNotMatch(src, /(?<![.\w])fetch\(|\bguardedFetch\b|\bpress_[a-z_]+\s*(?:WHERE|SET|\()/, `${id}/${f}: egress goes through ctx.fetch or pluginFetch, and no SQL`)
    }
    assert.ok(existsSync(join(DIR, id, 'README.md')), `${id}: README.md`)
    assert.ok(existsSync(join(DIR, id, 'test.mjs')), `${id}: test.mjs`)
  })
}
