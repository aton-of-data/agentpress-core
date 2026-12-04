/**
 * Releases: how a draft becomes what customers talk to.
 *
 *   draft ──submit──▶ version (pending) ──review──▶ approved ──rollout──▶ alpha / beta / stable
 *
 * A version is an immutable snapshot of the spec, submitted with a human
 * summary of what changed and what was tested. When the client's policy asks
 * for review (`requireReleaseReview`), someone holding `tenant.release.approve`
 * approves or rejects it; the author may not approve their own version unless
 * the policy says so. Without review, a submission is approved on the spot.
 *
 * Approved versions reach customers progressively. The rollout has one stable
 * version plus up to two canary tracks, each a percentage of the audience:
 *
 *   bucket 0 ……… alpha% ……………………………………… 100-beta% ……… 99
 *          [  alpha  )[           stable          )[  beta  ]
 *
 * A customer's bucket is a hash of (client, channel, customer id), so the same
 * person keeps the same version, and raising a track's percentage only ever
 * ADDS people to it. Alpha grows from the bottom, beta from the top, so moving
 * one never reshuffles the other.
 *
 * Exposure rule: giving more of the audience to a version that has never been
 * stable WIDENS exposure and, under review, needs an approver. Everything else
 * (halting a canary, lowering a percentage, rolling back to a version that was
 * stable before) narrows it and stays with whoever may publish: stopping a bad
 * release must never wait for a review.
 *
 * @module
 */

import { createHash } from 'node:crypto'

export const TRACKS = Object.freeze(['alpha', 'beta'])
export const TRACK_LABELS = Object.freeze({ alpha: 'alfa', beta: 'beta', stable: 'estável' })

/**
 * Construct parts that publish on their own. Editing one opens a branch;
 * publishing it opens a pull request that carries only that part, rebased
 * onto whatever is stable at merge time. Knowledge and plugin settings are
 * not here: they apply immediately.
 */
export const CONSTRUCT = Object.freeze({
  agents: { label: 'Agentes', keys: ['agents', 'persona', 'skills', 'tools'] },
  rules: { label: 'Regras', keys: ['rules'] },
  theme: { label: 'Aparência', keys: ['theme'] },
  channels: { label: 'Canais', keys: ['channels'] },
})

/** @param {string} section */
export const isSection = section => Object.prototype.hasOwnProperty.call(CONSTRUCT, section)

/** The keys of one part, in a fresh object. Missing keys stay missing. */
export function pickSection(spec, section) {
  const out = {}
  for (const k of CONSTRUCT[section].keys) if (spec?.[k] !== undefined) out[k] = spec[k]
  return out
}

/** `base` with one part replaced by the same part of `overlay`. */
export function applySection(base, overlay, section) {
  const next = structuredClone(base ?? {})
  const over = overlay ?? {}
  for (const k of CONSTRUCT[section].keys) {
    if (over[k] === undefined) delete next[k]
    else next[k] = structuredClone(over[k])
  }
  return next
}

/**
 * The parts a version carries. Stored as `agents,theme` so one column holds a
 * single-part pull request and a multi-part cut alike; unknown names drop out.
 * @param {string|string[]|null|undefined} v
 * @returns {string[]} in CONSTRUCT order, no duplicates
 */
export function parseSections(v) {
  const want = new Set((Array.isArray(v) ? v : String(v ?? '').split(',')).map(x => String(x).trim()))
  return Object.keys(CONSTRUCT).filter(k => want.has(k))
}

/**
 * `base` with several parts replaced, each from its own overlay. A cut takes
 * every part from the branch where it was edited, so `overlayOf(section)`.
 * @param {object} base
 * @param {string[]} sections
 * @param {(section: string) => object} overlayOf
 */
export function applySections(base, sections, overlayOf) {
  return sections.reduce((acc, section) => applySection(acc, overlayOf(section), section), base ?? {})
}

/** Diff limited to the given parts: other parts that moved meanwhile never show up as reverts. */
export const sectionsChanges = (beforeSpec, afterSpec, sections, hasPublished = true) =>
  sections.flatMap(section => sectionChanges(beforeSpec, afterSpec, section, hasPublished))

/** Content hash of one part: two editors of the same branch must start from the same one. */
export const sectionRevision = (spec, section) => draftKey(pickSection(spec, section))

/** Diff of one part. With no stable version yet, everything in the part is new. */
export function sectionChanges(beforeSpec, afterSpec, section, hasPublished = true) {
  const before = hasPublished ? pickSection(beforeSpec, section) : {}
  return specDiff(before, pickSection(afterSpec, section))
}

/** Session/run key of an unsaved draft: the same spec always gets the same key. */
export const draftKey = spec => `draft:${createHash('sha1').update(JSON.stringify(spec)).digest('hex').slice(0, 12)}`

/** Stable 0..99 bucket for one customer of one client. */
export function bucketOf(tenantId, audienceKey) {
  return parseInt(createHash('sha256').update(`${tenantId}|${audienceKey}`).digest('hex').slice(0, 8), 16) % 100
}

/**
 * Which version one customer gets right now.
 * @param {{ id: string, published: object|null, publishedVersion: number, rollout?: object }} tenant
 * @param {string} audienceKey  `${channel}:${externalId}`
 * @returns {{ spec: object|null, version: number, track: 'alpha'|'beta'|'stable' }}
 */
export function assignRelease(tenant, audienceKey) {
  const stable = { spec: tenant.published, version: tenant.publishedVersion, track: 'stable' }
  const tracks = tenant.rollout ?? {}
  if (!tracks.alpha && !tracks.beta) return stable
  const b = bucketOf(tenant.id, audienceKey)
  if (tracks.alpha?.spec && b < tracks.alpha.percent) return { spec: tracks.alpha.spec, version: tracks.alpha.version, track: 'alpha' }
  if (tracks.beta?.spec && b >= 100 - tracks.beta.percent) return { spec: tracks.beta.spec, version: tracks.beta.version, track: 'beta' }
  return stable
}

/** The rollout without the spec copies: what Studio and the audit log see. */
export function rolloutView(tenant) {
  const out = { stable: { version: tenant.publishedVersion, percent: 100 } }
  for (const k of TRACKS) {
    const tr = tenant.rollout?.[k]
    if (tr) { out[k] = { version: tr.version, percent: tr.percent }; out.stable.percent -= tr.percent }
  }
  return out
}

/** version → share of the audience (0..100). */
export function exposure({ stable, alpha, beta }) {
  const out = new Map()
  const add = (v, p) => { if (v && p > 0) out.set(v, (out.get(v) ?? 0) + p) }
  add(alpha?.version, alpha?.percent ?? 0)
  add(beta?.version, beta?.percent ?? 0)
  add(stable, 100 - (alpha?.percent ?? 0) - (beta?.percent ?? 0))
  return out
}

/**
 * Versions whose audience grows from `current` to `next` and that were never
 * stable. Non-empty means the change widens exposure.
 * @param {(v: number) => boolean} wasStable
 */
export function widenedVersions(current, next, wasStable) {
  const before = exposure(current)
  return [...exposure(next)].filter(([v, p]) => p > (before.get(v) ?? 0) && !wasStable(v)).map(([v]) => v)
}

/**
 * Shape and consistency of a proposed rollout.
 * @param {{ stable: number, alpha?: {version:number,percent:number}|null, beta?: {version:number,percent:number}|null }} next
 * @param {(v: number) => { status: string } | undefined} versionOf
 * @returns {string[]} problems
 */
export function rolloutProblems(next, versionOf) {
  const p = []
  const stable = versionOf(next.stable)
  if (!Number.isInteger(next.stable) || !stable) p.push(`versão estável v${next.stable} não existe`)
  else if (stable.status !== 'approved') p.push(`v${next.stable} não está aprovada`)
  let total = 0
  const seen = new Set([next.stable])
  for (const k of TRACKS) {
    const tr = next[k]
    if (!tr) continue
    if (!Number.isInteger(tr.percent) || tr.percent < 1 || tr.percent > 100) { p.push(`${TRACK_LABELS[k]}: porcentagem inteira entre 1 e 100`); continue }
    total += tr.percent
    const v = versionOf(tr.version)
    if (!Number.isInteger(tr.version) || !v) p.push(`${TRACK_LABELS[k]}: v${tr.version} não existe`)
    else if (v.status !== 'approved') p.push(`${TRACK_LABELS[k]}: v${tr.version} não está aprovada`)
    else if (tr.version === next.stable) p.push(`${TRACK_LABELS[k]}: v${tr.version} já é a versão estável`)
    else if (seen.has(tr.version)) p.push(`${TRACK_LABELS[k]}: v${tr.version} já está em outro trilho`)
    seen.add(tr.version)
  }
  if (total > 100) p.push('alfa + beta passam de 100%')
  return p
}

// ── diff ────────────────────────────────────────────────────────────────────

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
/** Arrays whose items are identified by a key, so a diff says "agent vendas", not "item 2". */
const keyOf = arr => (arr.length && arr.every(x => isObj(x) && typeof x.slug === 'string') ? 'slug'
  : arr.length && arr.every(x => isObj(x) && typeof x.name === 'string') ? 'name' : undefined)
const LONG = s => typeof s === 'string' && (s.length > 120 || s.includes('\n'))

/**
 * Line diff (LCS). Returns null when the texts are too big to compare cheaply.
 * @returns {{ op: ' '|'+'|'-', text: string }[] | null}
 */
export function lineDiff(a, b) {
  const x = String(a ?? '').split('\n')
  const y = String(b ?? '').split('\n')
  if (x.length * y.length > 4_000_000) return null
  const n = x.length
  const m = y.length
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ op: ' ', text: x[i] }); i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ op: '-', text: x[i++] })
    else out.push({ op: '+', text: y[j++] })
  }
  while (i < n) out.push({ op: '-', text: x[i++] })
  while (j < m) out.push({ op: '+', text: y[j++] })
  return out
}

/**
 * Structural diff of two specs.
 * @returns {{ path: string, kind: 'added'|'removed'|'changed'|'reordered', before?: any, after?: any, lines?: any[], added?: any[], removed?: any[] }[]}
 */
export function specDiff(before, after) {
  const out = []
  const walk = (a, b, path) => {
    if (same(a, b)) return
    if (a === undefined || a === null) return out.push({ path, kind: 'added', after: b })
    if (b === undefined || b === null) return out.push({ path, kind: 'removed', before: a })
    if (isObj(a) && isObj(b)) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], path ? `${path}.${k}` : k)
      return
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      const key = keyOf(a) && keyOf(a) === keyOf(b) ? keyOf(a) : !a.length ? keyOf(b) : !b.length ? keyOf(a) : undefined
      if (key) {
        const ma = new Map(a.map(x => [x[key], x]))
        const mb = new Map(b.map(x => [x[key], x]))
        for (const k of new Set([...ma.keys(), ...mb.keys()])) walk(ma.get(k), mb.get(k), `${path}[${k}]`)
        const order = xs => xs.map(x => x[key]).filter(k => ma.has(k) && mb.has(k))
        if (!same(order(a), order(b))) out.push({ path, kind: 'reordered', before: a.map(x => x[key]), after: b.map(x => x[key]) })
        return
      }
      if ([...a, ...b].every(v => !isObj(v) && !Array.isArray(v))) {
        return out.push({ path, kind: 'changed', before: a, after: b, added: b.filter(v => !a.includes(v)), removed: a.filter(v => !b.includes(v)) })
      }
    }
    const change = { path, kind: 'changed', before: a, after: b }
    if (LONG(a) || LONG(b)) { const lines = lineDiff(a, b); if (lines) change.lines = lines }
    out.push(change)
  }
  walk(before ?? {}, after ?? {}, '')
  return out
}

const SECTION = { name: 'Nome', language: 'Idioma', persona: 'Personalidade geral', agents: 'Agente', theme: 'Aparência', channels: 'Canais', rules: 'Regras do cliente', tools: 'Ferramenta HTTP', skills: 'Atalho', description: 'Descrição' }
const FIELD = { instructions: 'instruções', description: 'quando usar', tools: 'ferramentas', sources: 'fontes de conhecimento', tier: 'nível', model: 'modelo', failover: 'troca de modelo', effort: 'raciocínio', reminder: 'lembrete final', max_steps: 'passos máximos', max_tokens: 'teto de tokens', name: 'nome', theme: 'aparência', url: 'endereço', method: 'método', keywords: 'palavras-chave',
  welcome: 'boas-vindas', tagline: 'subtítulo', accent: 'cor principal', accent_2: 'cor secundária', background: 'fundo', text: 'cor do texto', mode: 'modo claro/escuro', logo: 'logo', font: 'fonte', suggestions: 'sugestões', avatar: 'avatar', web: 'site', whatsapp: 'WhatsApp', title: 'título' }

/** A first draft of the human summary, one line per section touched. The author edits it. */
export function describeDiff(changes) {
  const lines = new Map()
  const note = (k, s) => { if (!lines.has(k)) lines.set(k, new Set()); if (s) lines.get(k).add(s) }
  for (const c of changes) {
    const m = /^([a-z_]+)(?:\[([^\]]+)\])?(?:\.([a-z_]+))?/.exec(c.path)
    if (!m) continue
    const [, section, item, field] = m
    const label = SECTION[section] ?? section
    if (item) {
      const k = `${label} ${item}`
      if (!field && c.kind === 'added') note(k, 'novo')
      else if (!field && c.kind === 'removed') note(k, 'removido')
      else note(k, `${FIELD[field] ?? field ?? 'alterado'}`)
    } else if (c.kind === 'reordered') note(label, 'ordem alterada')
    else if (c.added || c.removed) note(label, [c.added?.length ? `+${c.added.length}` : '', c.removed?.length ? `−${c.removed.length}` : ''].filter(Boolean).join(' '))
    else note(label, field ? (FIELD[field] ?? field) : c.kind === 'added' ? 'adicionado' : c.kind === 'removed' ? 'removido' : 'alterado')
  }
  return [...lines].map(([k, v]) => `- ${k}: ${[...v].join(', ') || 'alterado'}`).join('\n')
}
