// Languages on every surface: the public catalog, errors by header, the visitor side in the CLIENT's
// language, e-mail, the booking page, and the Studio templates. The Studio DOM translator itself
// (MutationObserver, TreeWalker) needs a browser: only its pure parts run here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { startApp, fakeCtx, testStore } from './helpers.mjs'
import { catalogFor, translateText, translator } from '../packages/core/src/i18n.js'
import { extract } from '../scripts/i18n.mjs'
import { renderEmail } from '../packages/core/src/email.js'
import { TurnRuntime } from '../packages/core/src/runtime.js'
import { OfflineAdapter } from '../packages/core/src/offline.js'
import { PluginRegistry } from '../packages/core/src/plugins.js'

const en = translator('en')
const es = translator('es')
const text = file => readFileSync(file, 'utf8')

test('GET /press/v1/i18n/:locale: catalog, ETag, 404', async t => {
  const app = await startApp()
  t.after(app.close)
  const get = (locale, headers = {}) => fetch(`${app.base}/press/v1/i18n/${locale}`, { headers })
  const res = await get('en')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /json/)
  assert.match(res.headers.get('cache-control'), /max-age/)
  assert.deepEqual(await res.json(), { ...catalogFor('en') })
  const etag = res.headers.get('etag')
  assert.ok(etag)
  const again = await get('en', { 'if-none-match': etag })
  assert.equal(again.status, 304)
  assert.equal((await get('en', { 'if-none-match': '"other"' })).status, 200)
  assert.ok(Object.keys(await (await get('es')).json()).length > 0)
  // pt-BR is the source: only what the product overrides (nothing in the shipped config).
  assert.deepEqual(await (await get('pt-BR')).json(), { ...catalogFor('pt-BR') })
  for (const bad of ['fr', 'EN', 'en-GB', 'constructor', '..%2Fx', '__proto__']) assert.equal((await get(bad)).status, 404, bad)
  assert.equal((await get('fr')).headers.get('access-control-allow-origin'), '*', 'the chat page of any site may read it')
})

test('errors follow x-press-locale; an API client without it keeps Portuguese', async t => {
  const app = await startApp()
  t.after(app.close)
  const bad = headers => fetch(`${app.base}/press/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{nope' }).then(async r => ({ status: r.status, error: (await r.json()).error }))
  assert.deepEqual(await bad({}), { status: 400, error: 'JSON inválido' })
  assert.deepEqual(await bad({ 'x-press-locale': 'en' }), { status: 400, error: en('JSON inválido') })
  assert.notEqual(en('JSON inválido'), 'JSON inválido', 'the English catalog has it')
  assert.deepEqual(await bad({ 'x-press-locale': 'es' }), { status: 400, error: es('JSON inválido') })
  assert.deepEqual(await bad({ 'x-press-locale': 'fr' }), { status: 400, error: 'JSON inválido' }, 'an unsupported language is Portuguese')
  assert.deepEqual(await bad({ 'accept-language': 'en' }), { status: 400, error: 'JSON inválido' }, 'the API ignores the browser language')
  // The admin API: the same one place.
  const admin = await fetch(`${app.base}/press/api/nope`, { headers: { authorization: `Bearer ${app.adminToken}`, 'x-press-locale': 'en' } })
  assert.equal(admin.status, 404)
  assert.match((await admin.json()).error, /^(rota não encontrada|route not found)/)
  // A page answers in the browser's language; a script asking for JSON does not get it.
  const page = lang => fetch(`${app.base}/press/nada`, { headers: { accept: 'text/html', 'accept-language': lang } }).then(r => r.text())
  assert.equal(await page('en-US,en;q=0.9'), en('não encontrado'))
  assert.equal(await page('fr'), 'não encontrado')
  assert.equal(await fetch(`${app.base}/press/nada`, { headers: { 'accept-language': 'en' } }).then(r => r.text()), 'não encontrado')
})

test('Studio and the chat page load the very engine the host runs', async t => {
  const app = await startApp()
  t.after(app.close)
  const core = text('packages/core/src/i18n-text.js')
  for (const path of ['/press/studio/i18n-text.js', '/c/_/i18n-text.js']) {
    const res = await fetch(app.base + path)
    assert.equal(res.status, 200, path)
    assert.match(res.headers.get('content-type'), /javascript/)
    assert.equal(await res.text(), core)
  }
  assert.doesNotMatch(core, /^\s*import\b/m, 'the engine has no imports: it runs in a browser')
  assert.match(text('scripts/vercel/build.mjs'), /packages\/core\/src\/i18n-text\.js[\s\S]*press\/studio[\s\S]*c\/_/, 'the Vercel build copies it next to Studio and the chat page')
  assert.match(text('scripts/vercel/build.mjs'), /copy\('locales'/, 'and the function bundles the catalogs')
})

test('e-mail: fixed texts in the client language, the client\'s own words as written', () => {
  const base = { name: 'Loja', theme: { title: 'Loja', email: { templates: { first: { heading: 'Bem-vindo à nossa casa' } }, signature: 'Equipe Loja' } } }
  const mail = (language, template = 'first', data = {}) => renderEmail({ spec: { ...base, language }, slug: 'loja', publicUrl: 'https://x.test' }, template, { intro: 'Oi, Ana!', ...data })
  const pt = mail('pt-BR')
  assert.match(pt.text, /É só responder este e-mail\./)
  for (const [language, tr] of [['en', en], ['es', es]]) {
    const out = mail(language)
    assert.match(out.text, new RegExp(tr('É só responder este e-mail.').replace(/[.]/g, '\\.')))
    assert.match(out.text, new RegExp(tr('Você recebeu este e-mail porque deixou seu contato com {empresa}.', { empresa: 'Loja' }).slice(0, 20)))
    assert.doesNotMatch(out.text, /É só responder/)
    assert.match(out.html, new RegExp(`<html lang="${language}"`))
    assert.match(out.html, /Bem-vindo à nossa casa/, 'the client\'s heading is not translated')
    assert.match(out.text, /Oi, Ana!/, 'the agent\'s words are not translated')
    assert.match(out.text, /Equipe Loja/)
  }
  const own = mail('en', 'first', { closing: 'Fale com a gente!', footer: 'Rodapé nosso', heading: 'Título nosso' })
  assert.match(own.text, /Fale com a gente!/)
  assert.match(own.text, /Rodapé nosso/)
  assert.match(own.html, /Título nosso/)
  const slots = mail('en', 'reply', { slots: [{ label: 'seg., 09:00' }], replyTo: 'a@b.co' })
  assert.match(slots.text, new RegExp(en('Horários livres:')))
  assert.match(slots.html, new RegExp(`body=${encodeURIComponent(en('Pode ser {label}.', { label: 'seg., 09:00' }))}`))
  // Same spec, no language: Portuguese, as before.
  assert.equal(renderEmail({ spec: base, slug: 'loja' }, 'first', { intro: 'x' }).text, mail('pt-BR', 'first', { intro: 'x' }).text)
})

const published = async (store, slug, spec) => {
  const t = await store.createTenant({ slug, name: slug, spec: { name: slug, agents: [{ slug: 'a', name: 'A', instructions: 'ok' }], ...spec } })
  await store.publish(t.id, { by: 'test' })
  return store.getTenant(t.id)
}

test('the platform\'s fixed replies to a visitor follow spec.language', async t => {
  const { store, close } = await testStore()
  t.after(close)
  const rt = new TurnRuntime(fakeCtx(), store, new PluginRegistry(fakeCtx(), store, { binding: () => undefined }), { llmMode: 'offline', idleMs: 60_000, historyTurns: 2 })
  const ask = tenant => rt.runTurn({ tenant, channel: 'web', externalId: `v-${tenant.slug}`, text: 'oi' })
  rt.killed = () => true
  assert.equal((await ask(await published(store, 'ui-pt', {}))).reply, 'Este atendimento está temporariamente indisponível.')
  assert.equal((await ask(await published(store, 'ui-en', { language: 'en' }))).reply, en('Este atendimento está temporariamente indisponível.'))
  assert.equal((await ask(await published(store, 'ui-es', { language: 'es' }))).reply, es('Este atendimento está temporariamente indisponível.'))
  assert.notEqual(en('Este atendimento está temporariamente indisponível.'), 'Este atendimento está temporariamente indisponível.')
  // The model is told the client's language by name.
  rt.killed = () => false
  const en2 = await published(store, 'ui-en2', { language: 'en' })
  assert.match(rt.personaFor(en2, en2.published, en2.published.agents[0], 'web'), /idioma do atendimento: en\)/)
  const pt = await published(store, 'ui-pt2', {})
  assert.doesNotMatch(rt.personaFor(pt, pt.published, pt.published.agents[0], 'web'), /idioma do atendimento/)
  assert.match(rt.personaFor(pt, pt.published, pt.published.agents[0], 'web'), /Responda no idioma do cliente/)
})

test('offline answers quote the knowledge base in the client\'s language', async () => {
  const answer = async language => {
    const system = { role: 'system', content: [{ type: 'text', text: `regras${language ? ` (idioma do atendimento: ${language}).` : ''}` }] }
    const msgs = [system, { role: 'user', content: [{ type: 'text', text: 'preço?' }] }, { role: 'tool', content: [{ type: 'text', text: JSON.stringify({ hits: [{ title: 'Preços', text: 'Custa 10', source: 'x' }, { title: 'Prazos', text: 'Rápido', source: 'x' }] }) }] }]
    let out = ''
    for await (const c of new OfflineAdapter().stream({ messages: msgs, tools: [] })) if (c.type === 'text-delta') out += c.text
    return out
  }
  const pt = await answer(undefined)
  assert.ok(pt.startsWith('Custa 10'), 'the answer opens with the client\'s own words, not a fixed preface')
  assert.match(pt, /Fonte: Preços · veja também: Prazos$/)
  const e = await answer('en')
  assert.ok(e.startsWith('Custa 10'), e)
  assert.ok(e.endsWith(`${en('Fonte: {title}', { title: 'Preços' })} · ${en('veja também: {titles}', { titles: 'Prazos' })}`), e)
  assert.ok((await answer('es')).includes(es('Fonte: {title}', { title: 'Preços' })))
})

test('offline answers keep the passage\'s lines and pick the ones that answer', async () => {
  const { quotePassage } = await import('../packages/core/src/offline.js')
  const text = 'deixar de ser cobrado no mês seguinte.\nHorários\nSegunda a sexta das 8h às 19h.\nSábado das 8h às 13h.\nDomingo fechado.\nEndereço:\nRua Exemplo, 100.\n| Dia | Horário |\n|---|---|\n| Feriado | 9h às 12h |'
  const hours = quotePassage(text, 'Horários', 'que horas abre no sábado?')
  assert.equal(hours, 'Sábado das 8h às 13h.')
  const all = quotePassage(text, 'Horários', 'xyz')
  assert.ok(all.startsWith('• Segunda a sexta'), 'a fragment from the chunk overlap and the heading are dropped')
  assert.match(all, /• Endereço: Rua Exemplo, 100\./, 'a label and its value read as one line')
  assert.match(all, /• Feriado: 9h às 12h/, 'a table row reads as "cell: cell"')
  assert.ok(!/Dia: Horário|---/.test(all) || all.includes('Dia: Horário'), 'separator rows are gone')
  assert.doesNotMatch(all, /---/)
  const long = quotePassage(`${'Uma frase longa sobre o plano. '.repeat(30)}`, 'Plano', 'plano')
  assert.ok(long.length <= 420 && long.endsWith('.'), 'a long passage ends at a sentence')
})

test('Studio: the pure parts of the language module, and the templates that mark data', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-i18n-'))
  copyFileSync('apps/studio/i18n.js', join(dir, 'i18n.js'))
  copyFileSync('packages/core/src/i18n-text.js', join(dir, 'i18n-text.js'))
  const { match, pick, LOCALES } = await import(pathToFileURL(join(dir, 'i18n.js')).href)
  assert.deepEqual(['en-GB', 'pt', 'ES', 'fr', '', 'constructor', 'pt-BR'].map(match), ['en', 'pt-BR', 'es', undefined, undefined, undefined, 'pt-BR'])
  const store = v => ({ getItem: () => v })
  const meta = language => async () => ({ language })
  assert.equal(await pick({ storage: store('es'), languages: ['en'], fetchMeta: meta('pt-BR') }), 'es', 'the person\'s choice first')
  assert.equal(await pick({ storage: store('xx'), languages: ['fr', 'en-US'], fetchMeta: meta('es') }), 'en', 'then the browser')
  assert.equal(await pick({ storage: store(null), languages: ['fr', 'de'], fetchMeta: meta('es') }), 'es', 'then the product')
  assert.equal(await pick({ storage: store(null), languages: [], fetchMeta: async () => null }), 'pt-BR')
  assert.deepEqual(Object.values(LOCALES), ['Português', 'English', 'Español'], 'native names')

  const app = text('apps/studio/app.js')
  const index = text('apps/studio/index.html')
  assert.doesNotMatch(index, /<script(?![^>]*\bsrc=)/, 'no inline script: the CSP allows only files')
  assert.match(app, /from '\.\/i18n\.js'/)
  // Data written by people or models is marked in the templates.
  for (const [what, rx] of [
    ['message bubbles', /class="msg \$\{m\.role === 'user' \? 'user' : m\.role\}"\$\{m\.role === 'system' \? '' : ' translate="no"'\}/],
    ['the visitor bubble of the test chat', /class="msg user">\$\{nt\(text\)\}/],
    ['streamed model replies', /bubble\.translate = false/],
    ['card titles', /nt\(c\.title\)/], ['card briefs (a fixed plugin report is translated only whole)', /nt\(known\(c\.report\)\)/], ['lead names', /nt\(l\.name \|\| l\.email \|\| l\.phone\)/], ['lead company', /nt\(l\.company\)/],
    ['client names', /nt\(t\.name\)/], ['agent names', /nt\(a\.name\)/], ['agent instructions (in a pre: never translated)', /<pre class="read-text">\$\{esc\(a\.instructions\)\}/], ['agent descriptions', /nt\(a\.description\)/],
    ['conversation people', /nt\(c\.contact_name/], ['knowledge documents', /nt\(d\.title\)/], ['knowledge hits', /nt\(h\.text\)/],
    ['diffs', /class="diff-vals" translate="no"/], ['audit details', /class="mono sub" translate="no"/], ['members', /nt\(m\.email\)/],
  ]) assert.match(app, rx, what)
  // No data goes into a textarea, option or attribute wrapped in markup: that would show the tags.
  assert.doesNotMatch(app, /<textarea[^>]*>\$\{nt\(/)
  assert.doesNotMatch(app, /<option[^>]*>[^<`]*\$\{nt\(/)
  const obs = text('apps/studio/observability.js')
  assert.match(obs, /obs-msg" translate="no"/)
  assert.doesNotMatch(app + obs, /toLocale\w*\('pt-BR'|DateTimeFormat\('pt-BR'|NumberFormat\('pt-BR'/, 'dates and numbers use the active language')
  assert.match(app, /localeSelect\(\)/)
  assert.ok((app.match(/\$\{localeSelect\(\)\}/g) ?? []).length >= 3, 'sidebar, sign-in and invitation')
})

test('Studio: texts built from pieces go through tr(), and the extractor sees them however short', () => {
  const keys = new Set(extract())
  // Short lower-case words look like ids to the extractor: tr() is what marks them as text.
  for (const k of ['nada esperando', 'nenhum', 'tempo p50', 'tempo p95', 'editar', 'somente leitura', 'últimas 24 horas']) assert.ok(keys.has(k), k)
  const app = text('apps/studio/app.js')
  const obs = text('apps/studio/observability.js')
  assert.match(app, /t as tr \} from '\.\/i18n\.js'/)
  assert.match(obs, /t as tr \} from '\.\/i18n\.js'/)
  // What a screen shows when a value is put into a sentence and the sentence is put next to another.
  const PT = /\b(todos os|clientes|nenhuma?|nada|tempo|horas|editar|aprovar|Permissões|Quadro|Versionamento|Publicar já)\b/
  for (const locale of ['en', 'es']) {
    const c = catalogFor(locale)
    const tr = s => translateText(s, c)
    const screens = {
      summary: `${tr(`Ao publicar: vai na hora para ${tr('todos os clientes')}`)}.`,
      canary: tr(`Ao publicar: um aprovador revisa, depois vai para ${tr(`10% dos clientes (${tr('alfa')})`)}`),
      agentDraft: tr(`Fica salvo como rascunho de Agentes; os clientes continuam na versão atual até alguém publicar. ${tr(`Ao publicar: vai na hora para ${tr('todos os clientes')}`)}.`),
      versions: `${tr('nada esperando')} ${tr('Versionamento simples: tudo o que foi salvo vai junto.')} ${tr('Publicar já entrega aos clientes.')}`,
      limits: tr('nenhum'),
      observability: `${tr('tempo p50')} ${tr('tempo p95')} ${tr('últimas 24 horas')}`,
      board: translateText('Quadro desligado ou cliente pausado.', c),
      people: ['editar', 'publicar', 'aprovar versões', 'conhecimento', 'responder conversas'].map(tr).join(', '),
      plugins: tr(`Permissões: ${tr('nenhuma')}`),
    }
    // Spanish shares words with Portuguese ("nada esperando", "últimas 24 horas"): only English is checked by words.
    if (locale === 'en') for (const [screen, shown] of Object.entries(screens)) assert.doesNotMatch(shown, PT, `${screen}: ${shown}`)
    else assert.match(screens.summary + screens.plugins + screens.board, /todos los clientes[\s\S]*Permisos: ninguna[\s\S]*Tablero/)
  }
})

test('chat page: fixed texts go through the engine, the client\'s do not', () => {
  const chat = text('apps/web/chat.js')
  assert.match(chat, /from '\.\/i18n-text\.js'/)
  assert.match(chat, /loadCatalog\(site\.language/, 'the CLIENT\'s language, never navigator.language')
  assert.doesNotMatch(chat, /navigator\.language|Accept-Language/i)
  assert.match(chat, /t\('Mensagem recebida\. Um atendente responde por aqui\.'\)/)
  assert.match(chat, /if \(th\.placeholder\) \$\('input'\)\.placeholder = th\.placeholder/, 'the client\'s placeholder wins')
})
