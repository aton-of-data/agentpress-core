// Languages: negotiation, catalogs, and messages translated after they are built.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acceptLocale, catalogFor, catalogProblems, isPattern, LOCALES, matchLocale, readCatalog, SOURCE, translateMessage, translateText, translator } from '../packages/core/src/i18n.js'
import { extract } from '../scripts/i18n.mjs'

test('locale negotiation', () => {
  assert.deepEqual(['en-GB', 'pt', 'ES', 'fr', '', '../x', 'constructor'].map(matchLocale), ['en', 'pt-BR', 'es', undefined, undefined, undefined, undefined])
  assert.equal(acceptLocale('fr;q=1, es;q=0.4, en-US;q=0.8'), 'en')
  assert.equal(acceptLocale('en;q=0, es'), 'es')
  assert.equal(acceptLocale(undefined), undefined)
})

test('plugins extend the core catalog and the product overrides both', () => {
  const root = mkdtempSync(join(tmpdir(), 'i18n-'))
  const put = (dir, data) => { mkdirSync(join(root, dir), { recursive: true }); writeFileSync(join(root, dir, 'en.json'), JSON.stringify(data)) }
  put('locales', { Salvar: 'Save', Quadro: 'Board' })
  put(['plugins', 'x', 'locales'].join('/'), { Cartão: 'Card' })
  put(['config', 'locales'].join('/'), { Quadro: 'Pipeline' })
  const t = translator('en', catalogFor('en', root))
  assert.deepEqual([t('Salvar'), t('Cartão'), t('Quadro'), t('Sem tradução'), t('constructor')], ['Save', 'Card', 'Pipeline', 'Sem tradução', 'constructor'])
})

test('a built message is translated and its values are kept', () => {
  const c = { 'limite de {n} passos por mensagem': 'limit of {n} steps per message', 'cliente não encontrado': 'client not found', '{a}: {b}': '{b} of {a}' }
  assert.equal(translateMessage('cliente não encontrado', c), 'client not found')
  assert.equal(translateMessage('limite de 5 passos por mensagem', c), 'limit of 5 steps per message')
  assert.equal(translateMessage('outra coisa: aqui', c), 'outra coisa: aqui', 'too little fixed text to be sure')
  assert.equal(translateMessage('limite de {n} $& passos por mensagem', c), 'limit of {n} $& steps per message')
  const t0 = process.hrtime.bigint()
  translateMessage('limite de ' + ' passos por'.repeat(170) + 'x', c)
  assert.ok(Number(process.hrtime.bigint() - t0) < 50e6)
})

test('every shipped catalog keeps the variables of its source texts', () => {
  for (const locale of Object.keys(LOCALES).filter(l => l !== SOURCE)) {
    const files = [join('locales', `${locale}.json`), ...readdirSync('plugins').map(id => join('plugins', id, 'locales', `${locale}.json`))]
    for (const f of files) assert.deepEqual(catalogProblems(readCatalog(f)), [], f)
  }
})

// ── the shared engine (packages/core/src/i18n-text.js, also served to the browser) ──

/** The first engine, kept here as the reference: one regular expression per pattern, most fixed text first. */
function reference(message, catalog) {
  const text = String(message)
  if (catalog[text]) return catalog[text]
  if (text.length > 2000) return text
  const esc = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const list = Object.keys(catalog).filter(isPattern).sort((a, b) => b.replace(/\{\w+\}/g, '').length - a.replace(/\{\w+\}/g, '').length)
  for (const k of list) {
    const parts = k.split(/\{\w+\}/)
    const m = new RegExp(`^${parts.map(esc).join('([\\s\\S]*?)')}$`).exec(text)
    if (m) { const names = [...k.matchAll(/\{(\w+)\}/g)].map(x => x[1]); return catalog[k].replace(/\{(\w+)\}/g, (all, n) => (names.includes(n) ? m[names.lastIndexOf(n) + 1] : all)) }
  }
  return text
}

/** Every text the code holds, "translated" by marking it, and what a screen would show for it. */
const keys = extract()
const marked = Object.fromEntries(keys.map(k => [k, `«${k}»`]))
const VALUES = ['5', 'Maria $& "x"', 'linha\ncom quebra', ' espaço ', 'ativo', '', 'ç'.repeat(40)]
const screens = keys.flatMap(k => VALUES.slice(0, 4).map((v, i) => k.replace(/\{\d+\}/g, () => VALUES[(i + k.length) % VALUES.length])))

test('the engine gives the same answer as the regular-expression reference on every text of the code', () => {
  assert.ok(keys.length > 500 && screens.length > 2000)
  const bad = screens.filter(s => translateMessage(s, marked) !== reference(s, marked))
  assert.deepEqual(bad.slice(0, 5), [])
})

test('translateText: space kept around, collapsed inside, values translated only whole', () => {
  const c = { 'Salvar alterações': 'Save changes', 'Olá, {0}!': 'Hi, {0}!', ativo: 'active', 'status: {0}': '{0} is the status', 'há {0} h': '{0} h ago', 'de {0} a {1}': 'from {0} to {1}' }
  assert.equal(translateText('\n  Salvar\n   alterações  \n', c), '\n  Save changes  \n')
  assert.equal(translateText('Olá, Maria!', c), 'Hi, Maria!')
  assert.equal(translateText('Olá, ativo!', c), 'Hi, active!', 'a value that is a whole catalog text is translated')
  assert.equal(translateText('Olá, ativo hoje!', c), 'Hi, ativo hoje!', 'a part of one is not')
  assert.equal(translateText('há 5 h', c), '5 h ago', 'short fixed text with enough letters is a pattern')
  assert.equal(translateText('de ativo a Ana', c), 'from active to Ana')
  assert.equal(translateText('Sem tradução', c), 'Sem tradução')
  assert.equal(translateText('  texto   com  espaços  ', c), '  texto   com  espaços  ', 'untouched text is returned byte for byte')
  assert.equal(translateText('constructor', {}), 'constructor')
  assert.equal(translateText('Olá, $&!', c), 'Hi, $&!')
  assert.equal(translateText('', c), '')
  assert.equal(translateText('Salvar alterações', { 'Salvar alterações': '' }), 'Salvar alterações', 'an empty translation is no translation')
})

test('a thousand text nodes translate in under 15 ms once warm', () => {
  const patterns = keys.filter(k => /\{\d+\}/.test(k))
  const nodes = Array.from({ length: 1000 }, (_, i) => [
    `  Texto de uma pessoa número ${i}  `, keys[i % keys.length], patterns[i % patterns.length].replace(/\{\d+\}/g, `valor ${i}`), `Mensagem ${i} de um visitante`,
  ][i % 4])
  const run = () => { const t0 = process.hrtime.bigint(); for (const n of nodes) translateText(n, marked); return Number(process.hrtime.bigint() - t0) / 1e6 }
  run()
  // The best of several: a busy machine slows one run, not all.
  const best = Math.min(...Array.from({ length: 7 }, run), ...Array.from({ length: 5 }, () => { const fresh = nodes.map((n, i) => `${n} ${i}`); const t0 = process.hrtime.bigint(); for (const n of fresh) translateText(n, marked); return Number(process.hrtime.bigint() - t0) / 1e6 }))
  assert.ok(best < 15, `${best.toFixed(1)} ms`)
})

test('values of 2,000 characters never make a match go super-linear', () => {
  const c = { 'a {0} b {1} c {2} d {3} e': 'T {0}|{1}|{2}|{3}', 'início {0} fim': 'start {0} end' }
  const big = 'xyz '.repeat(500)
  const t0 = process.hrtime.bigint()
  for (let i = 0; i < 200; i++) {
    translateMessage(`a ${big} b ${big} c ${big} d ${big} nunca`, c)
    translateText(`a ${big.slice(0, 450)} b ${big.slice(0, 450)} c ${big.slice(0, 450)} d ${big.slice(0, 450)} e`, c)
  }
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 500)
  assert.equal(translateText(`a x b ${big.slice(0, 400)} c y d z e`, c), `T x|${big.slice(0, 400).trim()}|y|z`)
})

test('the memo is bounded and a translation never depends on what was translated before', () => {
  const c = { 'Olá, {0}!': 'Hi, {0}!' }
  for (let i = 0; i < 12_000; i++) translateText(`Olá, ${i}!`, c)
  assert.equal(translateText('Olá, 7!', c), 'Hi, 7!')
  assert.equal(translateText('Olá, 7!', c), 'Hi, 7!')
})

test('a text put together from known parts is translated, data around it is not', () => {
  const c = { baixa: 'low', versões: 'versions', clientes: 'clients', estável: 'stable', editar: 'edit', publicar: 'publish' }
  for (const [pt, en] of [['baixa · 20', 'low · 20'], ['34 versões', '34 versions'], ['clientes:', 'clients:'], ['estável v34 · 100%', 'stable v34 · 100%'], ['editar, publicar', 'edit, publish'], ['editar, Ana', 'editar, Ana'], ['Maria baixa', 'Maria baixa']]) assert.equal(translateText(pt, c), en)
})
