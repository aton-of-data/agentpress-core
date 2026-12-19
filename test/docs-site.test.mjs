// The documentation website (scripts/docs-site.mjs): renderer cases and a full build. No database.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, posix, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderMarkdown, safeUrl, slugify } from '../scripts/docs-site/render.mjs'
import { build, outPathFor, ROOT_PAGES } from '../scripts/docs-site.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

test('headings get GitHub-compatible ids: accents kept, duplicates numbered', () => {
  assert.equal(slugify('Configuração: o básico!'), 'configuração-o-básico')
  assert.equal(slugify('3. Start the platform (no key)'), '3-start-the-platform-no-key')
  const r = renderMarkdown('# Título\n\n## Passo\n\n## Passo\n\n### Passo\n\n## `code` and **bold**\n')
  assert.deepEqual(r.headings.map(h => h.id), ['passo', 'passo-1', 'passo-2', 'code-and-bold'])
  assert.equal(r.title, 'Título')
  assert.match(r.html, /<h2 id="passo-1">Passo/)
})

test('tables keep alignment, escaped pipes and inline markup', () => {
  const r = renderMarkdown('| Name | Qty | Mid |\n|:--|--:|:-:|\n| `a\\|b` | **3** | x |\n')
  assert.match(r.html, /<th class="align-left">Name<\/th><th class="align-right">Qty<\/th><th class="align-center">Mid<\/th>/)
  assert.match(r.html, /<td class="align-left"><code>a\|b<\/code><\/td>/)
  assert.match(r.html, /<td class="align-right"><strong>3<\/strong><\/td>/)
})

test('nested, ordered and task lists', () => {
  const r = renderMarkdown('- one\n  - two\n    - three\n- four\n\n3. a\n4. b\n\n- [ ] todo\n- [x] done\n')
  assert.match(r.html, /<ul>\n<li>one\n<ul>\n<li>two\n<ul>\n<li>three/)
  assert.match(r.html, /<ol start="3">/)
  assert.match(r.html, /<input type="checkbox" disabled aria-label="not done"> todo/)
  assert.match(r.html, /<input type="checkbox" disabled checked[^>]*> done/)
})

test('code fences escape HTML, carry the language class and never run the inline parser', () => {
  const r = renderMarkdown('```html\n<script>alert("x")</script> **not bold** [a](b)\n```\n\nand `<b>` inline\n')
  assert.match(r.html, /<code class="language-html">/)
  assert.ok(!r.html.includes('<script>'))
  assert.match(r.html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; \*\*not bold\*\* \[a\]\(b\)/)
  assert.match(r.html, /<code>&lt;b&gt;<\/code> inline/)
})

test('fences inside list items stay inside the item', () => {
  const r = renderMarkdown('1. Run:\n\n   ```bash\n   pnpm test\n   ```\n\n2. Next\n')
  assert.match(r.html, /<li>[\s\S]*pnpm test[\s\S]*<\/li>\n<li><p>Next/)
  assert.equal((r.html.match(/<ol>/g) || []).length, 1)
})

test('links and images go through the rewrite hooks', () => {
  const seen = []
  const r = renderMarkdown('[guide](foo.md#bar) and ![shot](img/a.png "T") and <https://example.com/x>', {
    rewriteLink: h => { seen.push(h); return { href: h.replace(/\.md/, '.html') } },
    rewriteImage: s => `assets/${s}`,
  })
  assert.match(r.html, /<a href="foo\.html#bar">guide<\/a>/)
  assert.match(r.html, /<img src="assets\/img\/a\.png" alt="shot" title="T"/)
  assert.match(r.html, /<a href="https:\/\/example\.com\/x" rel="noopener">/)
  assert.deepEqual(seen.slice(0, 1), ['foo.md#bar'])
})

test('raw HTML outside the allowlist is escaped; the allowlist passes', () => {
  const r = renderMarkdown('<img src=x onerror=alert(1)> <iframe src="//evil"></iframe> <kbd>Ctrl</kbd> <script>1</script>\n\n<details>\n<summary>More</summary>\n\nHidden **text**\n\n</details>\n')
  assert.ok(!/<img|<iframe|<script|onerror=alert\(1\)>/i.test(r.html.replace(/&lt;[^]*?&gt;/g, '')), r.html)
  assert.match(r.html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.match(r.html, /<kbd>Ctrl<\/kbd>/)
  assert.match(r.html, /<details>\n<summary>More<\/summary>/)
  assert.match(r.html, /<strong>text<\/strong>/)
  assert.match(r.html, /<\/details>/)
})

test('a javascript: or data: URL is refused in links and images', () => {
  assert.equal(safeUrl('javascript:alert(1)'), null)
  assert.equal(safeUrl(' JaVa\nScRiPt:alert(1)'), null)
  assert.equal(safeUrl('data:text/html;base64,AAAA'), null)
  assert.equal(safeUrl('//evil.example/x'), null)
  assert.equal(safeUrl('https://example.com'), 'https://example.com')
  assert.equal(safeUrl('../a.md#x'), '../a.md#x')
  const r = renderMarkdown('[x](javascript:alert(1)) ![y](data:image/svg+xml;base64,AAAA) [ok](https://example.com)')
  assert.ok(!/href="javascript|src="data/i.test(r.html))
  assert.match(r.html, /blocked-link/)
  assert.match(r.html, /<a href="https:\/\/example\.com"/)
})

test('alerts: GitHub markers and bold lead-ins become callouts; plain quotes stay quotes', () => {
  assert.match(renderMarkdown('> [!WARNING]\n> Careful.\n').html, /callout-warning[\s\S]*Warning[\s\S]*Careful/)
  assert.match(renderMarkdown('> **Note** this matters\n').html, /callout callout-note/)
  assert.match(renderMarkdown('> **DRAFT. Not legal advice.**\n').html, /callout-warning/)
  assert.match(renderMarkdown('> just a quote\n').html, /<blockquote>/)
})

test('mermaid stays readable source with a caption when no pinned script is configured', () => {
  const r = renderMarkdown('```mermaid\nflowchart LR\n  a["x<br/>y"] --> b\n```\n')
  assert.equal(r.hasMermaid, false)
  assert.match(r.html, /diagram-src/)
  assert.ok(!r.html.includes('<br/>'))
  const on = renderMarkdown('```mermaid\nflowchart LR\n  a --> b\n```\n', { mermaid: { url: 'https://cdn.example/m.js', integrity: 'sha384-x' } })
  assert.equal(on.hasMermaid, true)
  assert.match(on.html, /<pre class="mermaid">/)
})

test('output paths', () => {
  assert.equal(outPathFor('docs/README.md'), 'overview.html')
  assert.equal(outPathFor('docs/extending/README.md'), 'extending/index.html')
  assert.equal(outPathFor('docs/pt-BR/README.md'), 'pt-BR/index.html')
  assert.equal(outPathFor('docs/tutorials/01-first-run.md'), 'tutorials/01-first-run.html')
  assert.equal(outPathFor('CHANGELOG.md'), 'project/changelog.html')
})

// ---------------------------------------------------------------- full build

function walk(dir, found = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(dir, e.name), found)
    else found.push(join(dir, e.name))
  }
  return found
}
function docsMarkdown(dir = join(ROOT, 'docs'), found = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) docsMarkdown(join(dir, e.name), found)
    else if (e.name.endsWith('.md')) found.push(relative(ROOT, join(dir, e.name)).split('\\').join('/'))
  }
  return found
}

test('a full build: every page exists, every link resolves, nothing else is written', async () => {
  const out = mkdtempSync(join(tmpdir(), 'press-docs-site-'))
  try {
    const site = join(out, 'site')
    const res = await build({ out: site, base: '/agentpress-core/' })

    // every docs/**/*.md and every listed root file has a page with the required head tags
    const sources = [...docsMarkdown(), ...ROOT_PAGES.filter(f => existsSync(join(ROOT, f)))]
    for (const src of sources) {
      const page = join(site, outPathFor(src))
      assert.ok(existsSync(page), `no page for ${src}`)
      const html = readFileSync(page, 'utf8')
      assert.match(html, /<title>[^<]+<\/title>/, src)
      assert.match(html, /<meta name="description" content="[^"]+">/, src)
      assert.match(html, /<link rel="canonical" href="https:\/\/aton-of-data\.github\.io\/agentpress-core\/[^"]*">/, src)
      assert.match(html, /<meta property="og:title"/, src)
      assert.match(html, /<main id="main"/, src)
      assert.match(html, /class="skip"/, src)
    }
    for (const f of ['index.html', '404.html', 'sitemap.xml', 'robots.txt', 'llms.txt', 'search-index.json', 'assets/site.css', 'assets/site.js', 'reference/api.html', 'reference/openapi.yaml']) {
      assert.ok(existsSync(join(site, f)), `missing ${f}`)
    }

    // every internal link and every src points at a file in the output (or at https/mailto)
    const files = walk(site)
    const htmlFiles = files.filter(f => f.endsWith('.html'))
    const attr = /\s(?:href|src)="([^"]*)"/g
    let checked = 0
    for (const f of htmlFiles) {
      const html = readFileSync(f, 'utf8')
      const rel = relative(site, f).split('\\').join('/')
      const isNotFound = rel === '404.html'
      const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]))
      for (const [, raw] of html.matchAll(attr)) {
        const href = raw.replace(/&amp;/g, '&')
        if (/^(https:\/\/|mailto:)/.test(href)) continue
        assert.ok(!/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('//'), `${rel}: unexpected URL ${href}`)
        const [pathPart, hash] = href.split('#')
        if (isNotFound && pathPart.startsWith('/agentpress-core/')) {
          assert.ok(existsSync(join(site, pathPart.slice('/agentpress-core/'.length))), `${rel}: ${href}`)
          continue
        }
        if (!pathPart) { if (hash) assert.ok(ids.has(decodeURIComponent(hash)), `${rel}: #${hash} has no target`); continue }
        const target = posix.normalize(posix.join(posix.dirname(rel), decodeURI(pathPart)))
        assert.ok(!target.startsWith('..'), `${rel}: ${href} leaves the site`)
        assert.ok(existsSync(join(site, target)) && statSync(join(site, target)).isFile(), `${rel}: ${href} -> ${target} not in the output`)
        if (hash && target.endsWith('.html')) {
          const tid = new Set([...readFileSync(join(site, target), 'utf8').matchAll(/\sid="([^"]+)"/g)].map(m => m[1]))
          assert.ok(tid.has(decodeURIComponent(hash)), `${rel}: ${href} has no anchor ${hash}`)
        }
        checked++
      }
    }
    assert.ok(checked > 200, `only ${checked} internal links were checked`)

    // nothing outside the allowed sources and types
    const allowedExt = new Set(['.html', '.css', '.js', '.json', '.svg', '.xml', '.txt', '.yaml', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', ''])
    for (const f of files) {
      const rel = relative(site, f).split('\\').join('/')
      assert.ok(allowedExt.has(extname(rel)), `unexpected file type: ${rel}`)
      if (extname(rel) === '') assert.equal(rel, '.nojekyll')
      assert.ok(!/(^|\/)(\.env|data|ee|test|tests|node_modules|\.git|storages|profiles)(\/|$)/.test(rel), `forbidden path: ${rel}`)
    }
    assert.ok(files.some(f => f.endsWith('.webp')), 'the Studio screenshots are copied')
    assert.ok(!files.some(f => /(^|[\\/])(ee|test)[\\/]/.test(relative(site, f))))
    // the only YAML is the OpenAPI file; no Markdown sources are copied
    assert.deepEqual(files.filter(f => f.endsWith('.yaml')).map(f => relative(site, f)), ['reference/openapi.yaml'])
    assert.ok(!files.some(f => f.endsWith('.md')))

    // the search index is valid JSON with one entry per page
    const index = JSON.parse(readFileSync(join(site, 'search-index.json'), 'utf8'))
    assert.equal(index.length, res.pages.length)
    for (const e of index) {
      assert.ok(e.t && e.u && Array.isArray(e.h) && typeof e.x === 'string', JSON.stringify(e).slice(0, 80))
      assert.ok(existsSync(join(site, e.u)), e.u)
    }

    const home = readFileSync(join(site, 'index.html'), 'utf8')
    const baseUrl = 'https://aton-of-data.github.io/agentpress-core/'
    assert.ok(home.includes(`rel="canonical" href="${baseUrl}"`))
    assert.ok(home.includes(`hreflang="pt-BR" href="${baseUrl}pt-BR/index.html"`))
    assert.ok(home.includes(`property="og:image" content="${baseUrl}images/studio/en/board.webp"`))
    assert.ok(home.includes('href="assets/agentpress-icon.svg"'))
    const localizedHome = readFileSync(join(site, 'pt-BR/index.html'), 'utf8')
    assert.ok(localizedHome.includes(`hreflang="en" href="${baseUrl}"`))
    assert.ok(localizedHome.includes('property="og:locale" content="pt_BR"'))

    // the sitemap lists every page; the OpenAPI page lists operations grouped by tag
    const sitemap = readFileSync(join(site, 'sitemap.xml'), 'utf8')
    assert.equal((sitemap.match(/<loc>/g) || []).length, res.pages.length + 1)
    const api = readFileSync(join(site, 'reference/api.html'), 'utf8')
    assert.match(api, /<h2 id="public">Public/)
    assert.match(api, /class="method m-post"/)

    // a translated page links to its translations
    const pt = readFileSync(join(site, 'pt-BR/studio-guide.html'), 'utf8')
    assert.match(pt, /<html lang="pt-BR"/)
    assert.match(readFileSync(join(site, 'studio-guide.html'), 'utf8'), /hreflang="pt-BR"/)
    // no script from a third party without an integrity hash
    for (const f of htmlFiles) {
      for (const [tag] of readFileSync(f, 'utf8').matchAll(/<script[^>]*\ssrc="https:[^>]*>/g)) assert.match(tag, /integrity="sha384-/, f)
    }
    assert.ok(statSync(resolve(site, 'assets/site.js')).size > 1000)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('the build refuses an output folder that would erase the repository', async () => {
  await assert.rejects(() => build({ out: ROOT }), /refusing/)
  await assert.rejects(() => build({ out: dirname(ROOT) }), /refusing/)
})
