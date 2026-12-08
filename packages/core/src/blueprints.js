/**
 * Blueprints: a client as one portable YAML file (`format: 1`: `slug`, `spec`,
 * `knowledge`, …). Import is strict: a key this platform does not read is
 * refused and listed, never silently dropped.
 *
 * @module
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import * as yaml from 'js-yaml'
import { effectivePolicy, validateLocalPolicy, REASONING_EFFORTS } from './policy.js'
import { PRODUCT } from './product.js'
import { emailThemeProblems } from './email.js'
import { CONSTRUCT, applySection } from './releases.js'
import { EVALS_KEY, parseEvalSuite } from './evals.js'
import { agentCapacityProblem, projectCapacityProblem } from './edition.js'

/** The blueprint format this platform writes and reads. */
export const BLUEPRINT_FORMAT = 1

/** What each level of a blueprint may carry; the importer refuses any other key. `theme`, `channels` and `plugins` are open on purpose: plugins add their own. */
export const BLUEPRINT_KEYS = Object.freeze({
  top: Object.freeze(['format', 'slug', 'managed', 'version', 'evals_file', 'policy', 'spec', 'collections', 'knowledge', 'evals']),
  spec: Object.freeze(['name', 'description', 'language', 'persona', 'rules', 'skills', 'agents', 'tools', 'theme', 'channels', 'plugins']),
  agent: Object.freeze(['slug', 'name', 'description', 'keywords', 'instructions', 'tier', 'model', 'failover', 'effort', 'tools', 'max_steps', 'max_tokens', 'reminder', 'theme', 'internal', 'sources']),
})

/** Keys of earlier drafts: `storedSpec` drops them, an import refuses them and says what to do. */
const RETIRED = Object.freeze({
  spec: { policy: 'a política local fica em `policy`, no topo do arquivo', director: 'use o plugin Respostas fechadas' },
  agent: { knowledge: 'as fontes de um agente ficam em `sources`', temperature: 'o modelo não usa temperatura' },
  theme: { show_trace: 'a aparência não tem mais esse campo' },
})

const SLUG = /^[a-z0-9][a-z0-9-]{1,40}$/
export const AGENT_SLUG = /^[a-z0-9][a-z0-9-_]{0,40}$/
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/
/** An agent knowledge source: a collection slug, `plugin:<id>`, or a wildcard. */
const SOURCE = /^(\*|collections:\*|plugins:\*|plugin:[a-z0-9_]{2,40}|[a-z0-9][a-z0-9-]{0,40})$/

/** Hard ceilings on a spec. They bound prompt size (cost) and request size (memory). */
export const SPEC_LIMITS = Object.freeze({ bytes: 256_000, agents: 20, tools: 30, skills: 30, persona: 20_000, instructions: 20_000, description: 2_000, rules: 40, rule: 1_000 })

/**
 * Structural check of a client spec, shared by blueprint import and Studio's
 * draft save so neither path accepts what the other refuses.
 * @returns {string[]} problems; empty means acceptable
 */
export function validateSpec(spec) {
  const p = []
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return ['spec precisa ser um objeto']
  if (typeof spec.name !== 'string' || !spec.name.trim() || spec.name.length > 120) p.push('spec.name é obrigatório (até 120 caracteres)')
  if (JSON.stringify(spec).length > SPEC_LIMITS.bytes) p.push(`spec acima de ${SPEC_LIMITS.bytes / 1000} KB`)
  if (spec.persona !== undefined && (typeof spec.persona !== 'string' || spec.persona.length > SPEC_LIMITS.persona)) p.push(`persona: texto de até ${SPEC_LIMITS.persona} caracteres`)
  const agents = spec.agents ?? []
  if (!Array.isArray(agents) || agents.length > SPEC_LIMITS.agents) p.push(`agents: lista de até ${SPEC_LIMITS.agents}`)
  else {
    const seen = new Set()
    for (const a of agents) {
      if (!a || !AGENT_SLUG.test(a.slug ?? '')) { p.push(`slug de agente inválido: ${a?.slug}`); continue }
      if (seen.has(a.slug)) p.push(`slug de agente repetido: ${a.slug}`)
      seen.add(a.slug)
      if (typeof a.name !== 'string' || !a.name.trim()) p.push(`agente ${a.slug}: name é obrigatório`)
      if (a.instructions !== undefined && String(a.instructions).length > SPEC_LIMITS.instructions) p.push(`agente ${a.slug}: instruções longas demais`)
      if (a.description !== undefined && String(a.description).length > SPEC_LIMITS.description) p.push(`agente ${a.slug}: descrição longa demais`)
      if (a.tools !== undefined && (!Array.isArray(a.tools) || a.tools.some(t => typeof t !== 'string'))) p.push(`agente ${a.slug}: tools precisa ser uma lista de nomes`)
      if (a.max_steps !== undefined && !(Number.isInteger(a.max_steps) && a.max_steps >= 1 && a.max_steps <= 20)) p.push(`agente ${a.slug}: max_steps entre 1 e 20`)
      if (a.max_tokens !== undefined && !(Number.isInteger(a.max_tokens) && a.max_tokens >= 64 && a.max_tokens <= 4096)) p.push(`agente ${a.slug}: max_tokens entre 64 e 4096`)
      if (a.model !== undefined && a.model !== null && a.model !== '' && (typeof a.model !== 'string' || a.model.length > 120)) p.push(`agente ${a.slug}: model precisa ser o id de um modelo`)
      if (a.failover !== undefined && typeof a.failover !== 'boolean') p.push(`agente ${a.slug}: failover é true ou false`)
      if (a.internal !== undefined && typeof a.internal !== 'boolean') p.push(`agente ${a.slug}: internal é true ou false`)
      if (a.effort !== undefined && !REASONING_EFFORTS.includes(a.effort)) p.push(`agente ${a.slug}: effort é um de ${REASONING_EFFORTS.join(', ')}`)
      if (a.reminder !== undefined && (typeof a.reminder !== 'string' || a.reminder.length > 1500)) p.push(`agente ${a.slug}: reminder é um texto de até 1500 caracteres`)
      if (a.theme !== undefined) p.push(...themeProblems(a.theme, `agente ${a.slug}: theme`, AGENT_THEME))
      if (a.sources !== undefined && (!Array.isArray(a.sources) || a.sources.length > 40 || a.sources.some(x => typeof x !== 'string' || !SOURCE.test(x)))) {
        p.push(`agente ${a.slug}: sources é uma lista de coleções (slug) e conectores (plugin:<id>)`)
      }
    }
  }
  const tools = spec.tools ?? []
  if (!Array.isArray(tools) || tools.length > SPEC_LIMITS.tools) p.push(`tools: lista de até ${SPEC_LIMITS.tools}`)
  else for (const t of tools) {
    if (!TOOL_NAME.test(t?.name ?? '')) { p.push(`ferramenta com nome inválido: ${t?.name}`); continue }
    if (hasPlaceholderInOrigin(t.url)) { p.push(`ferramenta ${t.name}: {parâmetros} só no caminho ou na query, nunca no host`); continue }
    let u
    try { u = new URL(String(t.url ?? '').replace(/\{[a-zA-Z0-9_]+\}/g, 'x')) } catch { p.push(`ferramenta ${t.name}: url inválida`); continue }
    if (!['http:', 'https:'].includes(u.protocol)) p.push(`ferramenta ${t.name}: só http(s)`)
    if (t.method !== undefined && !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(String(t.method).toUpperCase())) p.push(`ferramenta ${t.name}: método inválido`)
  }
  if (spec.skills !== undefined && (!Array.isArray(spec.skills) || spec.skills.length > SPEC_LIMITS.skills)) p.push(`skills: lista de até ${SPEC_LIMITS.skills}`)
  if (spec.rules !== undefined) p.push(...rulesProblems(spec.rules, 'rules'))
  if (spec.theme !== undefined) p.push(...themeProblems(spec.theme, 'theme', SITE_THEME))
  return p
}

/**
 * Rules are short, one per item: the network's (settings `network_rules`) and
 * the client's (`spec.rules`). They land in the system prompt in a fixed order.
 * @returns {string[]} problems
 */
export function rulesProblems(rules, where = 'rules') {
  if (!Array.isArray(rules) || rules.length > SPEC_LIMITS.rules) return [`${where}: lista de até ${SPEC_LIMITS.rules} regras`]
  if (rules.some(r => typeof r !== 'string' || r.length > SPEC_LIMITS.rule)) return [`${where}: cada regra é um texto de até ${SPEC_LIMITS.rule} caracteres`]
  return []
}

const COLOR = /^#[0-9a-fA-F]{6}$/
const HTTPS_URL = v => { try { return new URL(v).protocol === 'https:' } catch { return false } }
/** Keys that end up in a style attribute or a URL: each one has a shape. */
const SITE_THEME = {
  accent: 'color', accent_2: 'color', background: 'color', surface: 'color', text: 'color',
  logo_url: 'image', font_url: 'font', source_url: 'url', hide_branding: 'bool',
}
const AGENT_THEME = { color: 'color', avatar: 'avatar', display_name: 'text' }
/** An agent avatar is an emoji/initials (≤ 4 chars) or an https image. */
function themeProblems(theme, where, shape) {
  if (!theme || typeof theme !== 'object' || Array.isArray(theme)) return [`${where} precisa ser um objeto`]
  const p = []
  for (const [k, kind] of Object.entries(shape)) {
    const v = theme[k]
    if (v === undefined || v === null || v === '') continue
    if (kind === 'bool') { if (typeof v !== 'boolean') p.push(`${where}.${k}: true ou false`); continue }
    if (typeof v !== 'string') { p.push(`${where}.${k}: texto`); continue }
    if (kind === 'color' && !COLOR.test(v)) p.push(`${where}.${k}: cor no formato #rrggbb`)
    if ((kind === 'image' || kind === 'url') && !HTTPS_URL(v) && !(kind === 'image' && v.startsWith('/'))) p.push(`${where}.${k}: endereço https`)
    if (kind === 'font' && !/^https:\/\/fonts\.googleapis\.com\/css2?\?/.test(v)) p.push(`${where}.${k}: só Google Fonts (https://fonts.googleapis.com/css2?...)`)
    if (kind === 'avatar' && !([...v].length <= 4 || HTTPS_URL(v))) p.push(`${where}.${k}: emoji/iniciais (até 4) ou imagem https`)
    if (kind === 'text' && v.length > 60) p.push(`${where}.${k}: até 60 caracteres`)
  }
  if (shape === SITE_THEME && theme.email !== undefined) p.push(...emailThemeProblems(theme.email, `${where}.email`))
  return p
}

/**
 * True when a `{param}` placeholder sits in the scheme, host or port of an
 * HTTP tool URL. The model fills placeholders, so one there would let it pick
 * the destination host.
 */
export function hasPlaceholderInOrigin(url) {
  const m = /^[^:/?#]*:\/\/([^/?#]*)/.exec(String(url ?? ''))
  const scheme = String(url ?? '').split(':')[0]
  return scheme.includes('{') || (m ? m[1].includes('{') : false)
}

const without = (obj, keys) => (obj && typeof obj === 'object' && !Array.isArray(obj) && keys.some(k => k in obj) ? Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k))) : obj)

/**
 * A spec as it is stored: without `plugins`. That section is applied to the
 * plugin tables on import (where secrets are masked and exports strip them);
 * kept in the spec it would hand plaintext secrets to every reader of the draft.
 * Also without the retired keys, so a draft saved by an older version can still
 * be read and saved again (a published version is never rewritten).
 */
export function storedSpec(spec) {
  const rest = without(spec ?? {}, ['plugins', ...Object.keys(RETIRED.spec)])
  if (Array.isArray(rest.agents)) rest.agents = rest.agents.map(a => without(a, Object.keys(RETIRED.agent)))
  if (rest.theme) rest.theme = without(rest.theme, Object.keys(RETIRED.theme))
  return rest
}

/**
 * Strict check of a blueprint's own shape: `format`, and the keys at the top,
 * in `spec` and in each agent. Content is `validateSpec`'s job.
 * @returns {string[]} problems; empty means acceptable
 */
export function blueprintProblems(bp) {
  const p = []
  if (bp.format !== undefined && bp.format !== BLUEPRINT_FORMAT) {
    return [`format ${JSON.stringify(bp.format)} não é suportado: este ${PRODUCT.name} lê o formato ${BLUEPRINT_FORMAT} (use \`format: ${BLUEPRINT_FORMAT}\` ou tire a chave)`]
  }
  const extra = (obj, allowed, where) => {
    const bad = Object.keys(obj).filter(k => !allowed.includes(k))
    if (bad.length) p.push(`${where}: chaves desconhecidas: ${bad.join(', ')}`)
  }
  extra(bp, BLUEPRINT_KEYS.top, 'blueprint')
  const spec = bp.spec
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return p
  const retired = (obj, table, where) => {
    for (const [k, why] of Object.entries(table)) if (k in obj) p.push(`${where}${k} foi removido: remova a chave (${why})`)
  }
  retired(spec, RETIRED.spec, 'spec.')
  extra(Object.fromEntries(Object.entries(spec).filter(([k]) => !(k in RETIRED.spec))), BLUEPRINT_KEYS.spec, 'spec')
  if (spec.theme && typeof spec.theme === 'object') retired(spec.theme, RETIRED.theme, 'spec.theme.')
  for (const a of Array.isArray(spec.agents) ? spec.agents : []) {
    if (!a || typeof a !== 'object' || Array.isArray(a)) continue
    const who = `spec.agents[${a.slug ?? '?'}]`
    retired(a, RETIRED.agent, `${who}.`)
    extra(Object.fromEntries(Object.entries(a).filter(([k]) => !(k in RETIRED.agent))), BLUEPRINT_KEYS.agent, who)
  }
  return p
}

/**
 * Keep every open rascunho (branch) equal to the working draft. A draft written
 * outside the branch routes (PUT /draft, the knowledge assistant, a blueprint
 * re-import) would otherwise leave the page showing one thing and "Publicar"
 * shipping another. Parts with changes and no branch get one; a part in review
 * keeps its snapshot (callers refuse to change it, see `sectionsInReview`).
 * @returns {Promise<string[]>} the parts whose branch was written or opened
 */
export async function syncOpenBranches(store, tenantId, { by } = {}) {
  const t = store.getTenant(tenantId)
  if (!t) return []
  const draft = storedSpec(t.draft)
  const published = storedSpec(t.published ?? {})
  const branches = await store.listBranches(tenantId, { active: true })
  const touched = []
  for (const section of Object.keys(CONSTRUCT)) {
    const b = branches.find(x => x.section === section)
    if (b?.status === 'review') continue
    const spec = t.publishedVersion ? applySection(published, draft, section) : draft
    const same = (x, y) => CONSTRUCT[section].keys.every(k => JSON.stringify(x?.[k]) === JSON.stringify(y?.[k]))
    if (b) {
      if (same(storedSpec(b.spec), spec)) continue
      await store.writeBranch(tenantId, b.id, { spec, draft, name: draft.name ?? t.name })
      touched.push(section)
    } else if (t.publishedVersion && !same(published, draft)) {
      await store.openBranch(tenantId, { section, spec, baseVersion: t.publishedVersion, by: by ?? null })
      touched.push(section)
    }
  }
  return touched
}

/** Parts of `next` that differ from the draft while their branch is in review: those may not change. */
export async function sectionsInReview(store, tenantId, next) {
  const t = store.getTenant(tenantId)
  if (!t) return []
  const draft = storedSpec(t.draft)
  const review = (await store.listBranches(tenantId, { active: true })).filter(b => b.status === 'review').map(b => b.section)
  return review.filter(section => CONSTRUCT[section].keys.some(k => JSON.stringify(draft[k]) !== JSON.stringify(next?.[k])))
}

/** Plugin settings live under spec.plugins.<id>; `enabled` toggles, the rest are settings. */
function splitPluginEntry(entry) {
  if (entry === null || entry === undefined) return { enabled: true, settings: {} }
  if (typeof entry !== 'object') return { enabled: !!entry, settings: {} }
  const { enabled = true, ...settings } = entry
  return { enabled: !!enabled, settings }
}

/** The knowledge service to write docs through: the one passed in, or the platform's. */
const kbFor = (registry, knowledge) => knowledge ?? registry?.knowledge

/**
 * Create or update a client from a blueprint, then publish it. Knowledge goes
 * through the knowledge service (Postgres + pgvector when configured), so
 * this is async. `collections` (optional) declares named knowledge bases;
 * each `knowledge` item may name its `collection` (default: the first one).
 * @returns {Promise<{ tenant: object, created: boolean, docs: number }>}
 */
export async function importBlueprint(store, registry, source, { actor = 'system', publish = true, knowledge } = {}) {
  const bp = typeof source === 'string' ? yaml.load(source) : source
  if (!bp || typeof bp !== 'object') throw new Error('blueprint vazio ou inválido')
  const slug = bp.slug
  if (!SLUG.test(slug ?? '')) throw new Error(`slug inválido: ${slug}`)
  const shape = blueprintProblems(bp)
  if (shape.length) throw new Error(shape.join('; '))
  const spec = registry.currentSpec(bp.spec ?? {})
  const problems = validateSpec(spec)
  if (bp.policy !== undefined && bp.policy !== null) problems.push(...validateLocalPolicy(store.getSetting('global_policy', {}), bp.policy).map(x => `policy: ${x}`))
  if (spec.plugins !== undefined && (typeof spec.plugins !== 'object' || Array.isArray(spec.plugins))) problems.push('spec.plugins precisa ser um objeto')
  if (bp.collections !== undefined && !(Array.isArray(bp.collections) && bp.collections.every(c => c && typeof c.slug === 'string'))) problems.push('collections: lista de { slug, name, description }')
  if (bp.knowledge !== undefined && bp.knowledge !== null && !Array.isArray(bp.knowledge)) problems.push('knowledge: lista de documentos')
  const kb = kbFor(registry, knowledge)
  if (!kb && (bp.collections?.length || bp.knowledge?.length)) problems.push('o blueprint traz documentos, mas este servidor não tem serviço de conhecimento')
  // An eval suite travels with the blueprint (same format as evals/*.evals.yaml).
  let evalsYaml
  if (bp.evals !== undefined && bp.evals !== null) {
    evalsYaml = typeof bp.evals === 'string' ? bp.evals : yaml.dump(bp.evals, { lineWidth: 120, noRefs: true })
    problems.push(...parseEvalSuite(evalsYaml).problems.map(x => `evals: ${x}`))
  }
  if (problems.length) throw new Error(problems.join('; '))

  let tenant = store.getTenantBySlug(slug)
  const created = !tenant
  const capacity = created ? projectCapacityProblem(registry.edition, store, spec) : agentCapacityProblem(registry.edition, store, tenant.id, spec)
  if (capacity) throw Object.assign(new Error(capacity), { status: 402 })
  if (created) tenant = await store.createTenant({ slug, name: spec.name, spec: storedSpec(spec), policy: bp.policy ?? {} })
  else {
    const locked = await sectionsInReview(store, tenant.id, storedSpec(spec))
    if (locked.length) throw new Error(`em revisão: ${locked.map(s => CONSTRUCT[s].label).join(', ')}. Aprove, recuse ou retire a versão antes de reimportar.`)
    await store.updateDraft(tenant.id, storedSpec(spec))
    if (!publish) await syncOpenBranches(store, tenant.id, { by: actor.replace(/^user:/, '') })
    if (bp.policy) await store.setTenantPolicy(tenant.id, bp.policy)
  }

  const plugins = { ...(spec.plugins ?? {}) }
  for (const { def } of registry.plugins.values()) if (!plugins[def.id] && def.impliedBy?.(spec)) plugins[def.id] = { enabled: true }
  for (const [id, entry] of Object.entries(plugins)) {
    const { enabled, settings } = splitPluginEntry(entry)
    // A connected account comes from a person's click, never from a file.
    for (const f of registry.get(id)?.settings ?? []) if (f.managed) delete settings[f.key]
    // Merge, never replace: an exported blueprint has its secrets stripped,
    // and re-importing it must not erase the credentials already stored.
    const current = store.getTenantPlugin(tenant.id, id)?.settings ?? {}
    await store.setTenantPlugin(tenant.id, id, { enabled, settings: { ...current, ...settings } })
  }

  let docs = 0
  if (kb) for (const c of bp.collections ?? []) {
    await kb.saveCollection(tenant.id, { slug: c.slug, name: c.name, description: c.description, chunkSize: c.chunk_size, chunkOverlap: c.chunk_overlap })
  }
  if (kb && Array.isArray(bp.knowledge)) {
    const cols = new Map((await kb.listCollections(tenant.id)).map(c => [c.id, c.slug]))
    // Re-import updates in place: same title in the same collection is the same document.
    const existing = new Map((await kb.listDocs(tenant.id)).map(d => [`${cols.get(d.collectionId) ?? ''}|${d.title}`, d.id]))
    for (const d of bp.knowledge) {
      if (!d?.title || !d?.text) continue
      // No collection named: the default one ("geral"), created only if some document needs it.
      const col = typeof d.collection === 'string' && d.collection ? d.collection : undefined
      await kb.saveDoc(tenant.id, { id: existing.get(`${col ?? 'geral'}|${d.title}`), collection: col, title: d.title, text: d.text, tags: d.tags ?? [], source: d.url ? 'url' : 'blueprint', url: d.url ?? null })
      docs++
    }
  }
  if (evalsYaml) await store.setSetting(EVALS_KEY(tenant.id), { yaml: evalsYaml, updatedAt: new Date().toISOString(), by: actor })
  await store.audit(actor, created ? 'tenant.create' : 'tenant.import', { tenantId: tenant.id, detail: { slug, docs, ...(evalsYaml ? { evals: true } : {}) } })
  let pendingVersion
  if (publish) {
    const note = created ? 'importado do blueprint' : 'reimportado do blueprint'
    // A client that requires review gets a version to review, not a silent publish.
    if (effectivePolicy(store.getSetting('global_policy', {}), store.getTenant(tenant.id).policy).requireReleaseReview) {
      pendingVersion = await store.submitRelease(tenant.id, { note, summary: `Blueprint ${slug} ${created ? 'importado' : 'reimportado'} (${docs} documentos de conhecimento).`, track: 'stable', by: actor.replace(/^user:/, ''), status: 'pending' })
      await store.audit(actor, 'release.submit', { tenantId: tenant.id, detail: { version: pendingVersion, track: 'stable', review: true, via: 'blueprint' } })
    } else {
      const v = await store.publish(tenant.id, { note, by: actor })
      await store.audit(actor, 'tenant.publish', { tenantId: tenant.id, detail: { version: v } })
    }
  }
  return { tenant: store.getTenant(tenant.id), created, docs, pendingVersion }
}

/** Settings key with the version of a managed blueprint last applied to this database. */
export const BLUEPRINT_SYNC_KEY = slug => `blueprint_sync:${slug}`

/**
 * Managed blueprints: a file with `managed: true` and an integer `version` is
 * the source of truth for its client. On boot, a version above the one this
 * database last applied is re-imported (published, or submitted for review
 * when the network requires it). Studio edits to that client are replaced, so
 * only mark a blueprint managed when the repository owns it (the product's own
 * client, `home` in config/product.yaml). `evals_file` (relative to the blueprint's folder, inside the
 * project) brings the client's eval suite along.
 *
 * @returns {Promise<{ slug: string, version: number, created: boolean, pendingVersion?: number }[]>} what was applied
 */
export async function syncManagedBlueprints(store, registry, dir, { knowledge, root = process.cwd(), logger } = {}) {
  const applied = []
  if (!existsSync(dir)) return applied
  const base = resolve(root)
  for (const f of readdirSync(dir).filter(f => /\.ya?ml$/.test(f) && !f.startsWith('_')).sort()) {
    let bp
    try { bp = yaml.load(readFileSync(join(dir, f), 'utf8')) } catch { continue }
    const version = Number(bp?.version)
    if (bp?.managed !== true || !Number.isInteger(version) || version < 1 || !SLUG.test(bp.slug ?? '')) continue
    if ((store.getSetting(BLUEPRINT_SYNC_KEY(bp.slug))?.version ?? 0) >= version) continue
    if (bp.evals_file && bp.evals === undefined) {
      const path = resolve(dir, String(bp.evals_file))
      if (!path.startsWith(base + sep) || !existsSync(path)) { logger?.warn?.('press: %s: evals_file %s not found inside the project', f, bp.evals_file); continue }
      bp.evals = readFileSync(path, 'utf8')
    }
    try {
      const r = await importBlueprint(store, registry, bp, { actor: 'system:blueprint-sync', knowledge })
      await store.setSetting(BLUEPRINT_SYNC_KEY(bp.slug), { version, at: new Date().toISOString(), file: f })
      applied.push({ slug: bp.slug, version, created: r.created, ...(r.pendingVersion ? { pendingVersion: r.pendingVersion } : {}) })
    } catch (e) {
      logger?.warn?.('press: managed blueprint %s v%d failed: %s', f, version, e?.message ?? e)
      store.audit('system', 'blueprint.sync_failed', { detail: { file: f, version, error: String(e?.message ?? e).slice(0, 300) } })
    }
  }
  return applied
}

/** The client as YAML. Secrets in plugin settings are stripped: a blueprint is shareable. */
export async function exportBlueprint(store, registry, tenantId, { knowledge } = {}) {
  const t = store.getTenant(tenantId)
  const spec = storedSpec(structuredClone(t.draft))
  spec.plugins = {}
  for (const p of store.listTenantPlugins(tenantId)) {
    const def = registry.get(p.pluginId)
    const secret = new Set((def?.settings ?? []).filter(f => f.type === 'secret' || f.managed).map(f => f.key))
    spec.plugins[p.pluginId] = { enabled: p.enabled, ...Object.fromEntries(Object.entries(p.settings).filter(([k]) => !secret.has(k))) }
  }
  const kb = kbFor(registry, knowledge)
  const cols = await kb?.listCollections(tenantId) ?? []
  const slugOf = new Map(cols.map(c => [c.id, c.slug]))
  const docs = []
  for (const d of await kb?.listDocs(tenantId) ?? []) {
    const full = await kb.getDoc(tenantId, d.id)
    docs.push({ title: full.title, ...(slugOf.get(full.collectionId) && slugOf.get(full.collectionId) !== 'geral' ? { collection: slugOf.get(full.collectionId) } : {}), ...(full.url ? { url: full.url } : {}), text: full.text, ...(full.tags?.length ? { tags: full.tags } : {}) })
  }
  const collections = cols.map(c => ({ slug: c.slug, name: c.name, ...(c.description ? { description: c.description } : {}), ...(c.chunkSize !== 900 ? { chunk_size: c.chunkSize } : {}), ...(c.chunkOverlap !== 120 ? { chunk_overlap: c.chunkOverlap } : {}) }))
  const saved = store.getSetting(EVALS_KEY(tenantId))?.yaml
  const evals = saved ? yaml.load(saved) : undefined
  return yaml.dump({ format: BLUEPRINT_FORMAT, slug: t.slug, policy: t.policy, spec, ...(collections.length ? { collections } : {}), knowledge: docs, ...(evals ? { evals } : {}) }, { lineWidth: 110, noRefs: true })
}
