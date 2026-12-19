#!/usr/bin/env node
// Builds the documentation website from the Markdown in docs/ and a few root files.
// Plain static HTML, CSS and one small script; no framework, no new dependency.
//
//   node scripts/docs-site.mjs [--out dist/docs] [--base /agentpress-core/] [--site https://aton-of-data.github.io]
//
// Only the sources below, the images they use and the OpenAPI file are read. The output holds
// nothing else: writeOut refuses any file type that is not on the list.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname, join, posix, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { esc, htmlToText, renderInline, renderMarkdown, slugify } from './docs-site/render.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const ASSETS = join(HERE, 'docs-site')

export const REPO = 'https://github.com/aton-of-data/agentpress-core'
export const PRODUCT_SITE = 'https://agentpress.com.br'
export const ROOT_PAGES = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'SUPPORT.md', 'TRADEMARK.md', 'ROADMAP.md', 'CHANGELOG.md', 'GOVERNANCE.md']
const OPENAPI_SRC = 'docs/reference/openapi.yaml'
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif'])
const OUTPUT_EXT = new Set(['.html', '.css', '.js', '.json', '.svg', '.xml', '.txt', '.yaml', '.nojekyll', ...IMAGE_EXT])
const DENY_SEGMENTS = new Set(['node_modules', '.git', 'data', 'ee', 'test', 'tests', 'logs', 'storages', 'sessions', 'profiles'])
// Mermaid is drawn only when both are set: a pinned URL and its SRI hash. Neither can be computed
// offline, so diagrams are shown as source with a caption until a maintainer fills them in.
export const MERMAID = { url: '', integrity: '' }

const LANGS = { en: { name: 'English', short: 'EN', dir: '' }, 'pt-BR': { name: 'Português', short: 'PT-BR', dir: 'docs/pt-BR/' }, es: { name: 'Español', short: 'ES', dir: 'docs/es/' } }
const UI = {
  en: { docs: 'Docs', search: 'Search docs', onPage: 'On this page', edit: 'Edit this page on GitHub', prev: 'Previous', next: 'Next', menu: 'Menu', theme: 'Toggle light and dark theme', skip: 'Skip to content', noResults: 'Nothing found', home: 'Documentation' },
  'pt-BR': { docs: 'Docs', search: 'Buscar na documentação', onPage: 'Nesta página', edit: 'Editar esta página no GitHub', prev: 'Anterior', next: 'Próxima', menu: 'Menu', theme: 'Alternar tema claro e escuro', skip: 'Ir para o conteúdo', noResults: 'Nada encontrado', home: 'Documentação' },
  es: { docs: 'Docs', search: 'Buscar en la documentación', onPage: 'En esta página', edit: 'Editar esta página en GitHub', prev: 'Anterior', next: 'Siguiente', menu: 'Menú', theme: 'Cambiar tema claro y oscuro', skip: 'Ir al contenido', noResults: 'Sin resultados', home: 'Documentación' },
}

const SECTIONS = [
  ['Start here', ['README.md', 'docs/README.md', 'docs/tutorials/*', 'docs/studio-guide.md', 'docs/ai-assisted-setup.md']],
  ['Guides', ['docs/product.md', 'docs/deployment.md', 'docs/studio.md', 'docs/knowledge.md', 'docs/multisite.md', 'docs/scouts.md', 'docs/bun.md']],
  ['Extending', ['docs/extending/README.md', 'docs/extending/*']],
  ['Reference', ['docs/reference/README.md', 'docs/reference/configuration.md', 'docs/reference/http-api.md', 'api', 'docs/cli.md', 'docs/blueprints.md', 'docs/plugins.md', 'docs/evals.md', 'docs/i18n.md', 'docs/observability.md', 'docs/stability.md']],
  ['Concepts', ['docs/architecture.md', 'docs/system.md', 'docs/security.md', 'docs/open-source.md']],
  ['Enterprise', ['docs/enterprise.md', 'docs/editions.md', 'docs/enterprise/*']],
  ['Project', ['GOVERNANCE.md', 'SECURITY.md', 'CONTRIBUTING.md', 'SUPPORT.md', 'TRADEMARK.md', 'ROADMAP.md', 'CHANGELOG.md', 'docs/release-audit.md', 'docs/decisions/README.md', 'docs/decisions/*']],
]
const LABELS = { 'README.md': 'README and quick start', 'docs/README.md': 'Documentation map', 'docs/extending/README.md': 'Extending: overview', 'docs/reference/README.md': 'Reference: index', 'docs/decisions/README.md': 'Decision records', api: 'HTTP API (OpenAPI)' }

/** Output path of a source file, relative to the site root. */
export function outPathFor(src) {
  if (!src.startsWith('docs/')) return `project/${src.replace(/\.md$/i, '').toLowerCase()}.html`
  const rel = src.slice(5).replace(/\.md$/i, '')
  if (rel === 'README') return 'overview.html'
  if (rel.endsWith('/README')) return `${rel.slice(0, -7)}/index.html`
  return `${rel}.html`
}
const langOf = src => (src.startsWith('docs/pt-BR/') ? 'pt-BR' : src.startsWith('docs/es/') ? 'es' : 'en')
const langKey = src => src.replace(/^docs\/(pt-BR|es)\//, 'docs/')

function walkMarkdown(dir, base, found = []) {
  for (const e of readdirSync(join(dir, base), { withFileTypes: true })) {
    const rel = posix.join(base, e.name)
    if (e.isDirectory()) { if (!DENY_SEGMENTS.has(e.name) && e.name !== 'images') walkMarkdown(dir, rel, found) } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) found.push(rel)
  }
  return found.sort()
}

/** Relative URL from one output file to another. */
function relUrl(fromOut, toOut) {
  const r = posix.relative(posix.dirname(fromOut), toOut)
  return r || posix.basename(toOut)
}

/**
 * Build the site.
 * @param {{ out?: string, base?: string, site?: string, root?: string }} [opts]
 * @returns {Promise<{ out: string, pages: object[], files: string[], warnings: string[] }>}
 */
export async function build({ out = 'dist/docs', base = '/agentpress-core/', site = 'https://aton-of-data.github.io', root = ROOT } = {}) {
  const outDir = resolve(out)
  base = `/${base.replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/')
  site = site.replace(/\/+$/, '')
  if (outDir === resolve(root) || resolve(root).startsWith(outDir + sep) || existsSync(join(outDir, '.git'))) throw new Error(`refusing to use ${outDir} as the output folder`)
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })

  const warnings = []
  const files = []
  const writeOut = (rel, data) => {
    const ext = extname(rel) || rel
    if (!OUTPUT_EXT.has(ext) && rel !== '.nojekyll') throw new Error(`refusing to write ${rel}`)
    if (rel.split('/').some(p => DENY_SEGMENTS.has(p) || p.startsWith('.env'))) throw new Error(`refusing to write ${rel}`)
    const dest = join(outDir, rel)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, data)
    files.push(rel)
  }

  // ---- sources
  const sources = [...ROOT_PAGES.filter(f => existsSync(join(root, f))), ...walkMarkdown(root, 'docs')]
  const pages = sources.map(src => ({ src, out: outPathFor(src), lang: langOf(src), key: langKey(src) }))
  const bySrc = new Map(pages.map(p => [p.src, p]))
  const outs = new Set(pages.map(p => p.out))
  if (outs.size !== pages.length) throw new Error('two sources map to the same output file')
  const API_OUT = 'reference/api.html'

  const assetUrls = new Map()
  const copyImage = abs => {
    const rel = relative(root, abs).split(sep).join('/')
    if (assetUrls.has(rel)) return assetUrls.get(rel)
    const to = rel.startsWith('docs/images/') ? rel.slice(5) : `assets/repo/${rel}`
    mkdirSync(dirname(join(outDir, to)), { recursive: true })
    cpSync(abs, join(outDir, to))
    files.push(to)
    assetUrls.set(rel, to)
    return to
  }

  const resolveRepoPath = (from, target) => {
    const joined = target.startsWith('/') ? posix.normalize(target.slice(1)) : posix.normalize(posix.join(posix.dirname(from), target))
    return joined.startsWith('..') ? null : joined
  }

  const makeCtx = page => ({
    mermaid: MERMAID.url && MERMAID.integrity ? MERMAID : null,
    rewriteLink(href) {
      if (href.startsWith('#')) return { href }
      const gh = new RegExp(`^${REPO.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(?:blob|tree)/main/([^#?]*)([#?].*)?$`).exec(href)
      let rel
      let rest = ''
      if (!gh && /^[a-z][a-z0-9+.-]*:/i.test(href)) return { href }
      if (gh) { rel = decodeURI(gh[1]).replace(/\/$/, ''); rest = gh[2] ?? '' } else {
        const m = /^([^#?]*)([#?].*)?$/.exec(href)
        rest = m[2] ?? ''
        try { rel = resolveRepoPath(page.src, decodeURI(m[1])) } catch { rel = null }
        if (m[1] === '') return { href }
        if (rel === null) { warnings.push(`${page.src}: link leaves the repository: ${href}`); return { href: '#' } }
      }
      const hit = bySrc.get(rel) ?? bySrc.get(`${rel}/README.md`) ?? bySrc.get(`${rel.replace(/\/$/, '')}/README.md`)
      if (hit) return { href: relUrl(page.out, hit.out) + rest }
      if (rel === OPENAPI_SRC) return { href: relUrl(page.out, 'reference/openapi.yaml') + rest }
      const abs = join(root, rel)
      if (existsSync(abs)) return { href: `${REPO}/${statSync(abs).isDirectory() ? 'tree' : 'blob'}/main/${rel}${rest}` }
      if (gh) return { href }
      warnings.push(`${page.src}: link target not found: ${href}`)
      return { href: `${REPO}/blob/main/${rel}${rest}` }
    },
    rewriteImage(src) {
      if (/^https:\/\//i.test(src)) return src
      let rel
      try { rel = resolveRepoPath(page.src, decodeURI(src.split(/[#?]/)[0])) } catch { rel = null }
      const abs = rel && join(root, rel)
      if (!rel || rel.split('/').some(seg => DENY_SEGMENTS.has(seg)) || !IMAGE_EXT.has(extname(rel).toLowerCase()) || !existsSync(abs) || !statSync(abs).isFile()) {
        warnings.push(`${page.src}: image not usable: ${src}`)
        return null
      }
      return relUrl(page.out, copyImage(abs))
    },
  })

  // ---- render
  for (const p of pages) {
    const md = readFileSync(join(root, p.src), 'utf8')
    const r = renderMarkdown(md, makeCtx(p))
    Object.assign(p, r, { title: r.title || basenameTitle(p.src), kind: 'md' })
    p.label = LABELS[p.src] ?? p.title
  }

  // ---- OpenAPI page
  let api = null
  const specPath = join(root, OPENAPI_SRC)
  if (existsSync(specPath)) {
    try {
      const yamlPath = createRequire(join(root, 'packages/core/package.json')).resolve('js-yaml')
      const yaml = await import(pathToFileURL(yamlPath).href)
      const spec = (yaml.load ?? yaml.default?.load)(readFileSync(specPath, 'utf8'))
      api = Object.assign(renderApiPage(spec), { src: OPENAPI_SRC, out: API_OUT, lang: 'en', kind: 'api', label: LABELS.api })
      writeOut('reference/openapi.yaml', readFileSync(specPath))
    } catch (err) { warnings.push(`API page skipped: ${err.message}`) }
  }
  const allPages = api ? [...pages, api] : pages
  const byOut = new Map(allPages.map(p => [p.out, p]))

  // ---- navigation
  const used = new Set()
  const nav = []
  const enPages = pages.filter(p => p.lang === 'en')
  const expand = pattern => {
    if (pattern === 'api') return api ? [api] : []
    if (pattern.endsWith('/*')) {
      const dir = pattern.slice(0, -1)
      return enPages.filter(p => p.src.startsWith(dir) && !p.src.slice(dir.length).includes('/') && !/README\.md$/.test(p.src)).sort((a, b) => a.src.localeCompare(b.src))
    }
    const p = bySrc.get(pattern)
    return p ? [p] : []
  }
  for (const [title, patterns] of SECTIONS) {
    const items = []
    for (const pat of patterns) for (const p of expand(pat)) if (!used.has(p.out)) { used.add(p.out); items.push(p) }
    if (items.length) nav.push({ title, items })
  }
  const rest = enPages.filter(p => !used.has(p.out))
  if (rest.length) nav.push({ title: 'More', items: rest })
  const order = nav.flatMap(g => g.items.map(p => ({ p, group: g })))
  order.forEach(({ p, group }, i) => {
    p.group = group.title
    const siblings = group.items
    const at = siblings.indexOf(p)
    p.prev = siblings[at - 1] ?? null
    p.next = siblings[at + 1] ?? null
    p.navIndex = i
  })
  const navByLang = lang => {
    const items = pages.filter(p => p.lang === lang)
    items.sort((a, b) => (a.src.endsWith('README.md') ? -1 : b.src.endsWith('README.md') ? 1 : a.src.localeCompare(b.src)))
    return [{ title: LANGS[lang].name, items }]
  }
  for (const lang of ['pt-BR', 'es']) {
    const items = navByLang(lang)[0].items
    items.forEach((p, i) => { p.group = LANGS[lang].name; p.prev = items[i - 1] ?? null; p.next = items[i + 1] ?? null })
  }

  // ---- translations of the same page
  const byKey = new Map()
  for (const p of pages) { if (!byKey.has(p.key)) byKey.set(p.key, {}); byKey.get(p.key)[p.lang] = p }

  // ---- write pages
  const ctxFor = (p, rootRel) => ({ site, base, rootRel, page: p, nav, navByLang, byKey, pages, bySrc, byOut })
  for (const p of allPages) {
    const rootRel = '../'.repeat(p.out.split('/').length - 1)
    writeOut(p.out, layoutPage(ctxFor(p, rootRel)))
  }
  const home = homePage(ctxFor(null, ''), pages, bySrc, byOut)
  writeOut('index.html', home)
  writeOut('404.html', notFoundPage({ site, base }))

  // ---- search, sitemap, assets
  const index = allPages.map(p => ({
    t: p.label ?? p.title, u: p.out, s: p.group ?? LANGS[p.lang].name, l: p.lang,
    h: p.headings.map(h => h.text).slice(0, 40),
    x: p.text.slice(0, 3000),
  }))
  writeOut('search-index.json', JSON.stringify(index))
  const urls = ['index.html', ...allPages.map(p => p.out)]
  writeOut('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `  <url><loc>${esc(site + base + (u === 'index.html' ? '' : u))}</loc></url>`).join('\n')}\n</urlset>\n`)
  writeOut('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${site}${base}sitemap.xml\n`)
  writeOut('llms.txt', llmsTxt({ site, base, pages: allPages }))
  writeOut('.nojekyll', '')
  for (const f of ['site.css', 'site.js']) writeOut(`assets/${f}`, readFileSync(join(ASSETS, f)))

  writeOut('assets/agentpress-icon.svg', readFileSync(join(ASSETS, 'favicon.svg')))

  return { out: outDir, pages: allPages, files, warnings }
}

function basenameTitle(src) {
  return posix.basename(src, '.md').replace(/[-_]+/g, ' ')
}

// ---------------------------------------------------------------- templates

const LOGO = '<span class="mark" aria-hidden="true">▲</span>'

const themeBoot = home => `(function(){var t;try{t=localStorage.getItem('docs-theme')}catch(e){}if(t!=='light'&&t!=='dark')t=${home ? "'dark'" : "matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'"};document.documentElement.setAttribute('data-theme',t)})()`

function head({ title, description, canonical, rootRel, lang, mermaid, siteRoot, alternates = {}, home = false }) {
  const image = siteRoot + 'images/studio/en/board.webp'
  const languages = Object.keys(alternates).length > 1
    ? Object.entries(alternates).map(([code, href]) => `<link rel="alternate" hreflang="${esc(code)}" href="${esc(href)}">`).join('\n')
    : ''
  const locale = { en: 'en_US', 'pt-BR': 'pt_BR', es: 'es_ES' }[lang]
  return `<!doctype html>
<html lang="${esc(lang)}" data-root="${esc(rootRel)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}">
${languages}\n<meta property="og:type" content="website">
<meta property="og:locale" content="${locale}">
<meta property="og:site_name" content="AgentPress Core documentation">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(image)}">
<meta property="og:image:width" content="1440">
<meta property="og:image:height" content="900">
<meta property="og:image:alt" content="The project board in AgentPress Studio">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${esc(image)}">
<meta name="theme-color" content="#111214">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="${rootRel}assets/agentpress-icon.svg" type="image/svg+xml">
<script>${themeBoot(home)}</script>
<link rel="stylesheet" href="${rootRel}assets/site.css">
<script defer src="${rootRel}assets/site.js"></script>
${mermaid ? `<script defer src="${esc(mermaid.url)}" integrity="${esc(mermaid.integrity)}" crossorigin="anonymous"></script>\n` : ''}</head>`
}

function topbar({ rootRel, lang, switcher }) {
  const t = UI[lang] ?? UI.en
  return `<a class="skip" href="#main">${t.skip}</a>
<header class="topbar">
  <button class="icon-btn menu-btn" type="button" aria-controls="sidebar" aria-expanded="false" aria-label="${t.menu}"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg></button>
  <a class="brand" href="${rootRel}index.html" aria-label="AgentPress ${t.docs}">${LOGO}<span class="brand-name">AgentPress</span><span class="docs-label">${t.docs}</span></a>
  <nav class="topnav" aria-label="Main">
    <a href="${PRODUCT_SITE}" rel="noopener">agentpress.com.br</a>
    <a href="${REPO}" rel="noopener">GitHub</a>
  </nav>
  <div class="topbar-end">
    ${switcher}
    <form class="search" role="search" onsubmit="return false">
      <input id="q" type="search" placeholder="${esc(t.search)} (/)" aria-label="${esc(t.search)}" autocomplete="off" spellcheck="false" aria-controls="results" aria-expanded="false">
      <ul id="results" class="results" role="listbox" hidden></ul>
    </form>
    <button class="icon-btn theme-btn" type="button" aria-label="${esc(t.theme)}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9c0-.5-.1-1-.2-1.4A6 6 0 0 1 12.4 3.2 9 9 0 0 0 12 3z" fill="currentColor"/></svg></button>
  </div>
</header>`
}

function footer(rootRel) {
  return `<footer class="footer"><p class="f-copy">${LOGO}© AgentPress</p><nav aria-label="Footer"><a href="${PRODUCT_SITE}" rel="noopener">agentpress.com.br</a><a href="${REPO}" rel="noopener">GitHub</a><a href="${REPO}/blob/main/LICENSE" rel="noopener">Apache-2.0</a><a href="${rootRel}project/security.html">Security</a><a href="${REPO}" rel="noopener">Open source core</a></nav></footer>`
}

function sidebar({ rootRel, groups, current, lang }) {
  const t = UI[lang] ?? UI.en
  const html = groups.map(g => {
    const open = g.items.some(p => p === current)
    return `<details class="nav-group"${open ? ' open' : ''}><summary>${esc(g.title)}</summary><ul>${g.items.map(p => `<li><a href="${rootRel}${p.out}"${p === current ? ' aria-current="page"' : ''}>${esc(p.label ?? p.title)}</a></li>`).join('')}</ul></details>`
  }).join('\n')
  return `<nav id="sidebar" class="sidebar" aria-label="${esc(t.home)}">\n${html}\n</nav>`
}

function layoutPage({ site, base, rootRel, page: p, nav, navByLang, byKey, pages }) {
  const lang = p.lang
  const t = UI[lang] ?? UI.en
  const groups = lang === 'en' ? nav : navByLang(lang)
  const variants = p.key && byKey.get(p.key)
  const switcher = variants && Object.keys(variants).length > 1
    ? `<nav class="lang" aria-label="Language">${Object.keys(LANGS).filter(l => variants[l]).map(l => `<a href="${rootRel}${variants[l].out}" hreflang="${l}" lang="${l}"${l === lang ? ' aria-current="true"' : ''}>${LANGS[l].short}</a>`).join('')}</nav>`
    : ''
  const isOverview = p.key === 'docs/README.md' && lang === 'en'
  const alternates = Object.fromEntries(Object.entries(isOverview ? {} : variants || {}).map(([code, variant]) => [code, site + base + variant.out]))
  if (p.key === 'docs/README.md' && !isOverview) alternates.en = site + base
  const toc = p.headings.filter(h => h.level <= 3)
  const tocHtml = toc.length > 1
    ? `<aside class="toc" aria-label="${esc(t.onPage)}"><p class="toc-title">${t.onPage}</p><ul>${toc.map(h => `<li class="l${h.level}"><a href="#${esc(h.id)}">${esc(h.text)}</a></li>`).join('')}</ul></aside>`
    : '<aside class="toc" aria-hidden="true"></aside>'
  const pager = p.prev || p.next
    ? `<nav class="pager" aria-label="Pager">${p.prev ? `<a class="prev" href="${rootRel}${p.prev.out}" rel="prev"><span>${t.prev}</span>${esc(p.prev.label ?? p.prev.title)}</a>` : '<span></span>'}${p.next ? `<a class="next" href="${rootRel}${p.next.out}" rel="next"><span>${t.next}</span>${esc(p.next.label ?? p.next.title)}</a>` : '<span></span>'}</nav>`
    : ''
  const description = p.description || p.title
  const crumb = p.group ? `<p class="crumb">${esc(p.group)}</p>` : ''
  const mermaid = p.hasMermaid ? MERMAID : null
  const title = p.title === 'AgentPress Core' ? 'AgentPress Core documentation' : /AgentPress Core/.test(p.title) ? p.title : `${p.title} · AgentPress Core`
  return `${head({ title, description: description.slice(0, 200), canonical: site + base + p.out, rootRel, lang, mermaid, siteRoot: site + base, alternates })}
<body>
${topbar({ rootRel, lang, switcher })}
<div class="shell">
${sidebar({ rootRel, groups, current: p, lang })}
<main id="main" class="main" tabindex="-1">
<article class="doc">
${crumb}
${p.html}
</article>
${pager}
<p class="edit"><a href="${REPO}/edit/main/${esc(p.src)}" rel="noopener">${t.edit}</a></p>
</main>
${tocHtml}
</div>
${footer(rootRel)}
</body>
</html>
`
}

const CARDS = [
  ['Quick start', 'project/readme.html#quick-start', 'Clone, start with no model key and talk to the sample client.'],
  ['Tutorials', 'tutorials/01-first-run.html', 'First run, first plugin, first blueprint and Docker, in order.'],
  ['Plugins', 'extending/index.html', 'Add tools, hooks, channels and jobs with one folder.'],
  ['Blueprints', 'blueprints.html', 'A whole client as one YAML file you can import and export.'],
  ['Evals', 'evals.html', 'A YAML suite that says how the agents must behave.'],
  ['Enterprise', 'enterprise.html', 'SSO, custom roles and audit export, and how to get them.'],
  ['API reference', 'reference/api.html', 'Every HTTP route, grouped by tag, from the OpenAPI file.'],
  ['Configuration', 'reference/configuration.html', 'Environment variables, config files and defaults.'],
]

function homePage({ site, base }, pages, bySrc, byOut) {
  const cards = CARDS.filter(([, href]) => byOut.has(href.split('#')[0]) || pages.some(p => p.out === href.split('#')[0]))
  const shot = existsSync(join(ROOT, 'docs/images/studio/en/board.webp')) ? 'images/studio/en/board.webp' : null
  const studio = byOut.get('studio-guide.html')
  const langLinks = ['pt-BR', 'es'].filter(l => byOut.has(`${l}/index.html`)).map(l => `<a href="${l}/index.html" hreflang="${l}" lang="${l}">${LANGS[l].name}</a>`)
  const desc = 'Build and self-host multi-tenant AI agents with AgentPress Core. Follow the quick start, learn Studio, build plugins and blueprints, and browse the HTTP API.'
  const alternates = { en: site + base }
  for (const code of ['pt-BR', 'es']) {
    if (byOut.has(`${code}/index.html`)) alternates[code] = site + base + `${code}/index.html`
  }
  return `${head({ title: 'AgentPress Core Docs | Build and Self-Host AI Agents', description: desc, canonical: site + base, rootRel: '', lang: 'en', siteRoot: site + base, alternates, home: true })}
<body class="home">
${topbar({ rootRel: '', lang: 'en', switcher: '' })}
<main id="main" class="home-main" tabindex="-1">
<section class="hero">
  <div class="hero-text">
    <p class="eyebrow"><span class="dot" aria-hidden="true"></span>Open source, Apache-2.0</p>
    <h1>Build and self-host <span>AI agents.</span></h1>
    <p class="lead">Run AI agents for multiple clients from one Studio. Get started with the open-source framework, then build plugins, ship blueprints and explore the HTTP API.</p>
    <p class="cta"><a class="btn primary" href="project/readme.html#quick-start">Quick start</a> <a class="btn" href="tutorials/01-first-run.html">Start the tutorials</a> <a class="btn ghost" href="overview.html">Documentation map</a></p>
    ${langLinks.length ? `<p class="langs">Also in: ${langLinks.join(' · ')}</p>` : ''}
  </div>
  ${shot ? `<figure class="hero-shot"><img src="${shot}" alt="Studio, the admin screen: the board of a client" width="1200" height="750"></figure>` : ''}
</section>
<section class="cards" aria-label="Where to start">
${cards.map(([title, href, text]) => `<a class="card" href="${href}"><h2>${esc(title)}</h2><p>${esc(text)}</p></a>`).join('\n')}
${studio ? `<a class="card card-wide" href="studio-guide.html">${shot ? `<img src="images/studio/en/agents.webp" alt="Studio: the agents screen" loading="lazy">` : ''}<div><h2>Studio guide</h2><p>Every Studio screen with a picture and what you do there.</p></div></a>` : ''}
</section>
</main>
${footer('')}
</body>
</html>
`
}

/**
 * `llms.txt` (https://llmstxt.org): a plain index of the English pages for language models and coding
 * agents. Facts only, the same ones the pages state.
 * @param {{ site: string, base: string, pages: Array<{ lang: string, out: string, title?: string, label?: string, description?: string, group?: string }> }} o
 */
export function llmsTxt({ site, base, pages }) {
  const groups = new Map()
  for (const p of pages.filter(p => p.lang === 'en')) {
    const g = p.group ?? 'Other'
    if (!groups.has(g)) groups.set(g, [])
    const full = String(p.description ?? '').replace(/\s+/g, ' ').replace(/ ([.,:;])/g, '$1').trim()
    const sentence = full.match(/^.{20,200}?[.!?](?= |$)/)?.[0] ?? full
    const desc = sentence.length <= 200 ? sentence : `${sentence.slice(0, 200).replace(/\s+\S*$/, '')}…`
    groups.get(g).push(`- [${p.label ?? p.title ?? p.out}](${site}${base}${p.out})${desc && desc !== (p.label ?? p.title) ? `: ${desc}` : ''}`)
  }
  return `# AgentPress Core

> Open-source Node.js framework (Apache-2.0) to run multi-client AI customer-service agents: an admin
> panel (Studio), a public chat, plugins for tools and channels, clients described as YAML
> blueprints, and eval suites. Works with any model provider, or offline with no model key.

- Start a project: \`npx agentpress-core setup\` (empty folder, deploys to Vercel and Neon) or
  \`npx agentpress-core new my-app\` (local). Needs Node 22.19+ and Postgres with pgvector.
- Generated projects include \`AGENTS.md\` and skills in \`.claude/\` for coding agents.
- Community edition is free: 3 projects and 10 agents. An Enterprise licence key lifts the caps;
  keys are verified offline.
- Source: https://github.com/aton-of-data/agentpress-core. npm: https://www.npmjs.com/package/agentpress-core

${[...groups].map(([g, lines]) => `## ${g}\n\n${lines.join('\n')}\n`).join('\n')}`
}

function notFoundPage({ site, base }) {
  const rootRel = base
  return `${head({ title: 'Page not found · AgentPress Core', description: 'This page does not exist in the AgentPress Core documentation.', canonical: site + base, rootRel, lang: 'en', siteRoot: site + base }).replace('<meta name="viewport"', '<meta name="robots" content="noindex">\n<meta name="viewport"')}
<body class="home">
${topbar({ rootRel, lang: 'en', switcher: '' })}
<main id="main" class="home-main notfound" tabindex="-1">
<p class="eyebrow">404</p>
<h1>This page does not exist</h1>
<p class="lead">The link may be old. Search the documentation with the box above, or start from the <a href="${base}index.html">home page</a>.</p>
</main>
${footer(rootRel)}
</body>
</html>
`
}

// ---------------------------------------------------------------- API page

function renderApiPage(spec) {
  const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options']
  const ref = obj => {
    let cur = obj
    for (let guard = 0; cur?.$ref && guard < 5; guard++) {
      cur = String(cur.$ref).replace(/^#\//, '').split('/').reduce((o, k) => o?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], spec) ?? {}
    }
    return cur ?? {}
  }
  const refName = obj => (obj?.$ref ? String(obj.$ref).split('/').pop() : null)
  const typeOf = s => {
    if (!s) return ''
    if (s.$ref) return refName(s)
    if (s.type === 'array') return `array of ${typeOf(s.items) || 'any'}`
    return [s.type, s.format, s.enum ? `one of ${s.enum.join(', ')}` : ''].filter(Boolean).join(', ')
  }
  const md = t => renderInline(String(t ?? '').replace(/\s+/g, ' ').trim())
  const tags = (spec.tags ?? []).map(t => t.name)
  const groups = new Map(tags.map(t => [t, []]))
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const method of methods) {
      const op = item[method]
      if (!op) continue
      const tag = op.tags?.[0] ?? 'Other'
      if (!groups.has(tag)) groups.set(tag, [])
      groups.get(tag).push({ method, path, op, shared: item.parameters ?? [] })
    }
  }
  const headings = []
  let html = `<h1 id="http-api">${esc(spec.info?.title ?? 'HTTP API')}</h1>\n`
  const intro = renderMarkdown(String(spec.info?.description ?? ''))
  html += `${intro.html}<p>OpenAPI ${esc(spec.openapi ?? '')}, version ${esc(spec.info?.version ?? '')}. <a href="openapi.yaml">Download openapi.yaml</a>. ${(spec.servers ?? []).map(s => `Server: <code>${esc(s.url)}</code> (${esc(s.description ?? '')})`).join(' ')}</p>\n`
  html += '<p class="muted">Each route lists its authentication, parameters and the status codes it returns. Open a route to see them.</p>\n'
  const used = new Set()
  for (const [tag, ops] of groups) {
    if (!ops.length) continue
    let id = slugify(tag) || 'other'
    while (used.has(id)) id += '-1'
    used.add(id)
    headings.push({ level: 2, id, text: tag })
    html += `<h2 id="${esc(id)}">${esc(tag)} <span class="count">${ops.length}</span><a class="anchor" href="#${esc(id)}" aria-label="Permalink to this heading">#</a></h2>\n<div class="ops">\n`
    for (const { method, path, op, shared } of ops) {
      const secured = op.security ? (op.security.length ? op.security.flatMap(s => Object.keys(s)).join(', ') : 'none') : 'inherited'
      const params = [...shared, ...(op.parameters ?? [])].map(ref)
      const rows = params.map(pr => `<tr><td><code>${esc(pr.name)}</code></td><td>${esc(pr.in)}</td><td>${pr.required ? 'yes' : 'no'}</td><td>${esc(typeOf(ref(pr.schema ?? {})) || typeOf(pr.schema))}</td><td>${md(pr.description)}</td></tr>`)
      const body = op.requestBody ? ref(op.requestBody) : null
      const bodyHtml = body
        ? `<p><strong>Request body</strong>${body.required ? ' (required)' : ''}: ${Object.entries(body.content ?? {}).map(([type, c]) => `<code>${esc(type)}</code>${typeOf(c.schema) ? ` as <code>${esc(typeOf(c.schema))}</code>` : ''}`).join(', ')}</p>`
        : ''
      const responses = Object.entries(op.responses ?? {}).map(([code, r0]) => {
        const r = ref(r0)
        return `<tr><td><code>${esc(code)}</code></td><td>${md(r.description)}</td></tr>`
      })
      html += `<details class="op op-${method}" id="${esc(op.operationId ?? `${method}-${path}`)}"><summary><span class="method m-${method}">${method.toUpperCase()}</span><code class="path">${esc(path)}</code><span class="op-summary">${md(op.summary)}</span></summary>
<div class="op-body">${op.description ? `<p>${md(op.description)}</p>` : ''}<p><strong>Authentication</strong>: ${esc(secured === 'inherited' ? 'see the API description' : secured)}${op.operationId ? ` · <strong>operationId</strong>: <code>${esc(op.operationId)}</code>` : ''}</p>
${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>In</th><th>Required</th><th>Type</th><th>Description</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>` : ''}${bodyHtml}
${responses.length ? `<div class="table-wrap"><table><thead><tr><th>Status</th><th>Meaning</th></tr></thead><tbody>${responses.join('')}</tbody></table></div>` : ''}</div></details>\n`
    }
    html += '</div>\n'
  }
  const text = htmlToText(html.replace(/<a class="anchor"[^>]*>#<\/a>/g, ''))
  return { html, headings, title: spec.info?.title ?? 'HTTP API', description: htmlToText(intro.html).slice(0, 200) || 'The HTTP API as an OpenAPI file.', text, hasMermaid: false }
}

// ---------------------------------------------------------------- command line

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const { out, pages, files, warnings } = await build({ out: opt('--out') ?? 'dist/docs', base: opt('--base') ?? '/agentpress-core/', site: opt('--site') ?? 'https://aton-of-data.github.io' })
  for (const w of warnings) console.warn(`warning: ${w}`)
  console.log(`docs site: ${pages.length} pages, ${files.length} files in ${relative(process.cwd(), out) || '.'}`)
}
