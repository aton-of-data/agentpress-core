// Documentation site behaviour: theme toggle, mobile menu, copy buttons, image zoom, search, table of contents.
(function () {
  'use strict'
  var root = document.documentElement
  var rootRel = root.getAttribute('data-root') || ''
  var $ = function (s, c) { return (c || document).querySelector(s) }
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)) }

  // theme
  var themeBtn = $('.theme-btn')
  if (themeBtn) themeBtn.addEventListener('click', function () {
    var dark = root.getAttribute('data-theme') === 'dark' ||
      (!root.getAttribute('data-theme') && window.matchMedia('(prefers-color-scheme: dark)').matches)
    var next = dark ? 'light' : 'dark'
    root.setAttribute('data-theme', next)
    try { localStorage.setItem('docs-theme', next) } catch (e) { /* private mode */ }
  })

  // mobile menu
  var menuBtn = $('.menu-btn')
  function setNav(open) {
    document.body.classList.toggle('nav-open', open)
    if (menuBtn) menuBtn.setAttribute('aria-expanded', String(open))
  }
  if (menuBtn) menuBtn.addEventListener('click', function () { setNav(!document.body.classList.contains('nav-open')) })
  $$('.sidebar a').forEach(function (a) { a.addEventListener('click', function () { setNav(false) }) })
  var current = $('.sidebar a[aria-current="page"]')
  if (current && current.scrollIntoView) { var sb = $('.sidebar'); if (sb) sb.scrollTop = Math.max(0, current.offsetTop - 120) }

  // copy buttons
  $$('.code-block').forEach(function (block) {
    var btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'copy'
    btn.textContent = 'Copy'
    btn.setAttribute('aria-label', 'Copy code')
    btn.addEventListener('click', function () {
      var text = (block.querySelector('pre') || block).innerText.replace(/\n$/, '')
      var done = function () { btn.textContent = 'Copied'; btn.classList.add('done'); setTimeout(function () { btn.textContent = 'Copy'; btn.classList.remove('done') }, 1600) }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () {})
      else {
        var ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select()
        try { document.execCommand('copy'); done() } catch (e) { /* ignore */ }
        document.body.removeChild(ta)
      }
    })
    block.appendChild(btn)
  })

  // image zoom
  $$('.doc img').forEach(function (img) {
    if (img.closest('a')) return
    img.addEventListener('click', function () {
      var overlay = document.createElement('div')
      overlay.className = 'zoom'
      overlay.setAttribute('role', 'dialog')
      overlay.setAttribute('aria-label', img.alt || 'Image')
      overlay.tabIndex = -1
      var big = document.createElement('img')
      big.src = img.currentSrc || img.src
      big.alt = img.alt
      overlay.appendChild(big)
      function close() { document.removeEventListener('keydown', onKey); overlay.remove(); img.focus && img.focus() }
      function onKey(e) { if (e.key === 'Escape') close() }
      overlay.addEventListener('click', close)
      document.addEventListener('keydown', onKey)
      document.body.appendChild(overlay)
      overlay.focus()
    })
    img.tabIndex = 0
    img.addEventListener('keydown', function (e) { if (e.key === 'Enter') img.click() })
  })

  // table of contents: mark the heading being read
  var tocLinks = $$('.toc a')
  if (tocLinks.length && 'IntersectionObserver' in window) {
    var map = {}
    tocLinks.forEach(function (a) { map[decodeURIComponent(a.getAttribute('href').slice(1))] = a })
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) {
          tocLinks.forEach(function (a) { a.classList.remove('active') })
          var a = map[e.target.id]
          if (a) a.classList.add('active')
        }
      })
    }, { rootMargin: '-70px 0px -70% 0px' })
    Object.keys(map).forEach(function (id) { var h = document.getElementById(id); if (h) io.observe(h) })
  }

  // search
  var input = $('#q')
  var list = $('#results')
  var index = null
  var loading = null
  var selected = -1
  function load() {
    if (index) return Promise.resolve(index)
    if (!loading) loading = fetch(rootRel + 'search-index.json').then(function (r) { return r.json() }).then(function (d) { index = d; return d }).catch(function () { index = []; return index })
    return loading
  }
  function norm(s) { return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '') }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] }) }
  function mark(text, terms) {
    var out = ''
    var low = norm(text)
    var i = 0
    while (i < text.length) {
      var best = null
      terms.forEach(function (t) { var at = low.indexOf(t, i); if (at >= 0 && (!best || at < best.at)) best = { at: at, len: t.length } })
      if (!best) break
      out += escapeHtml(text.slice(i, best.at)) + '<mark>' + escapeHtml(text.slice(best.at, best.at + best.len)) + '</mark>'
      i = best.at + best.len
    }
    return out + escapeHtml(text.slice(i))
  }
  function snippet(text, terms) {
    var low = norm(text)
    var at = -1
    terms.forEach(function (t) { var k = low.indexOf(t); if (k >= 0 && (at < 0 || k < at)) at = k })
    var from = Math.max(0, at - 50)
    var piece = text.slice(from, from + 150)
    return (from > 0 ? '… ' : '') + mark(piece, terms) + (from + 150 < text.length ? ' …' : '')
  }
  function search(q) {
    var terms = norm(q).split(/\s+/).filter(Boolean)
    if (!terms.length) return []
    var lang = root.getAttribute('lang') || 'en'
    var hits = []
    index.forEach(function (p) {
      var t = norm(p.t)
      var h = norm(p.h.join(' | '))
      var x = norm(p.x)
      var score = 0
      for (var i = 0; i < terms.length; i++) {
        var term = terms[i]
        var s = (t.indexOf(term) >= 0 ? 10 : 0) + (h.indexOf(term) >= 0 ? 5 : 0) + (x.indexOf(term) >= 0 ? 1 : 0)
        if (!s) return
        score += s
      }
      if (p.l === lang) score += 2
      hits.push({ p: p, score: score, terms: terms })
    })
    hits.sort(function (a, b) { return b.score - a.score })
    return hits.slice(0, 8)
  }
  function render(hits, terms) {
    if (!hits.length) { list.innerHTML = '<li class="none">Nothing found</li>'; return }
    list.innerHTML = hits.map(function (h, i) {
      return '<li role="presentation"><a role="option" id="r' + i + '" href="' + escapeHtml(rootRel + encodeURI(h.p.u)) + '"><span class="r-title">' + mark(h.p.t, terms) + '</span><span class="r-sec">' + escapeHtml(h.p.s) + '</span><span class="r-snip">' + snippet(h.p.x, terms) + '</span></a></li>'
    }).join('')
  }
  function show(open) { list.hidden = !open; input.setAttribute('aria-expanded', String(open)) }
  function select(i) {
    var items = $$('a', list)
    if (!items.length) return
    selected = (i + items.length) % items.length
    items.forEach(function (a, k) { a.setAttribute('aria-selected', String(k === selected)) })
    items[selected].scrollIntoView({ block: 'nearest' })
  }
  if (input && list) {
    input.setAttribute('role', 'combobox')
    list.setAttribute('aria-label', 'Search results')
    input.addEventListener('focus', load)
    input.addEventListener('input', function () {
      var q = input.value.trim()
      if (!q) { show(false); return }
      load().then(function () {
        var hits = search(q)
        render(hits, norm(q).split(/\s+/).filter(Boolean))
        selected = -1
        show(true)
      })
    })
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); select(selected + 1) } else if (e.key === 'ArrowUp') { e.preventDefault(); select(selected - 1) } else if (e.key === 'Enter') {
        var items = $$('a', list)
        var target = items[selected >= 0 ? selected : 0]
        if (target) location.href = target.href
      } else if (e.key === 'Escape') { show(false); input.blur() }
    })
    document.addEventListener('click', function (e) { if (!e.target.closest('.search')) show(false) })
    document.addEventListener('keydown', function (e) {
      var tag = (e.target.tagName || '').toLowerCase()
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && tag !== 'input' && tag !== 'textarea' && !e.target.isContentEditable) {
        e.preventDefault()
        input.focus()
        input.select()
      }
    })
  }
})()
