/**
 * Permissions (who may do what in Studio) and policy (what an agent may do at
 * run time), each with a GLOBAL and a LOCAL (per-client) layer.
 *
 * The one rule both layers follow: LOCAL CAN ONLY NARROW GLOBAL. A client's
 * policy can forbid a tool, lower a budget, or pick a subset of the allowed
 * models; it can never re-allow what the platform forbade. `effectivePolicy`
 * is the single function that combines them, and every enforcement point
 * (agent setup, the execution guard, the turn budget check, Studio) calls it.
 *
 * @module
 */

/** Studio permissions. Strings, so a role table reads at a glance. */
export const PERMISSIONS = Object.freeze([
  'tenant.read', 'tenant.edit', 'tenant.publish', 'tenant.release.approve', 'tenant.delete', 'tenant.create',
  'agents.edit', 'knowledge.edit', 'theme.edit', 'channels.edit',
  'plugins.toggle', 'plugins.configure',
  'policy.local.edit', 'policy.global.edit', 'plugins.global.edit',
  'inbox.read', 'inbox.reply', 'runs.read', 'leads.read', 'leads.write', 'kanban.read', 'kanban.write',
  'users.tenant.manage', 'users.global.manage', 'audit.read', 'playground.use',
])

/** Global roles: span every client. */
export const GLOBAL_ROLES = Object.freeze({
  platform_admin: { label: 'Administrador da plataforma', grants: ['*'] },
  agency_manager: {
    label: 'Gestor da agência',
    grants: ['tenant.*', 'agents.*', 'knowledge.*', 'theme.*', 'channels.*', 'plugins.toggle', 'plugins.configure',
      'policy.local.edit', 'inbox.*', 'runs.*', 'leads.*', 'kanban.read', 'kanban.write', 'users.tenant.manage', 'audit.read', 'playground.use'],
  },
  auditor: { label: 'Auditor (somente leitura)', grants: ['tenant.read', 'inbox.read', 'runs.read', 'leads.read', 'kanban.read', 'audit.read'] },
})

/** Local roles: one client only. */
export const TENANT_ROLES = Object.freeze({
  owner: {
    label: 'Dono',
    grants: ['tenant.read', 'tenant.edit', 'tenant.publish', 'tenant.release.approve', 'agents.*', 'knowledge.*', 'theme.*', 'channels.*',
      'plugins.toggle', 'plugins.configure', 'policy.local.edit', 'inbox.*', 'runs.*', 'leads.*', 'kanban.read', 'kanban.write', 'users.tenant.manage',
      'audit.read', 'playground.use'],
  },
  editor: {
    label: 'Editor',
    grants: ['tenant.read', 'tenant.edit', 'tenant.publish', 'agents.*', 'knowledge.*', 'theme.*', 'plugins.configure',
      'inbox.read', 'runs.read', 'kanban.read', 'kanban.write', 'playground.use'],
  },
  attendant: { label: 'Atendente', grants: ['tenant.read', 'inbox.*', 'leads.*', 'kanban.read', 'kanban.write', 'playground.use'] },
  viewer: { label: 'Leitor', grants: ['tenant.read', 'inbox.read', 'runs.read', 'kanban.read'] },
})

const grantMatches = (grant, perm) => grant === '*' || grant === perm || (grant.endsWith('.*') && perm.startsWith(grant.slice(0, -1)))

/**
 * @param {{ globalRole?: string|null, memberships: Record<string,string> }} user
 * @param {string} perm
 * @param {string} [tenantId] - required for tenant-scoped permissions
 */
export function can(user, perm, tenantId) {
  if (!user) return false
  const g = user.globalRole ? roleGrants('global', user.globalRole) : undefined
  if (g && g.some(gr => grantMatches(gr, perm))) return true
  if (tenantId === undefined) return false
  const role = user.memberships?.[tenantId]
  const t = role ? roleGrants('tenant', role) : undefined
  return !!t && t.some(gr => grantMatches(gr, perm))
}

let roleSource = () => []

/**
 * Where custom roles come from (the setting `custom_roles`). The core wires
 * it to the store; the default has none. Called on every `can`, so it must be cheap.
 * @param {() => Array<{ id: string, label: string, scope: 'global'|'tenant', grants: string[] }>} fn
 */
export function setRoleSource(fn) { roleSource = typeof fn === 'function' ? fn : () => [] }

/** Custom roles now in force. */
export function customRoles() {
  const list = roleSource()
  return Array.isArray(list) ? list : []
}

/** Grants of a role id in a scope: built-in table first, then the custom list. Undefined when unknown. */
function roleGrants(scope, id) {
  const table = scope === 'global' ? GLOBAL_ROLES : TENANT_ROLES
  if (Object.hasOwn(table, id)) return table[id].grants
  return customRoles().find(r => r.id === id && r.scope === scope)?.grants
}

/** The role, built-in or custom, for a scope. Undefined when unknown. */
export function findRole(scope, id) {
  const table = scope === 'global' ? GLOBAL_ROLES : TENANT_ROLES
  if (typeof id !== 'string') return undefined
  if (Object.hasOwn(table, id)) return { id, ...table[id], scope, builtin: true }
  const r = customRoles().find(x => x.id === id && x.scope === scope)
  return r ? { ...r, builtin: false } : undefined
}

export const MAX_CUSTOM_ROLES = 50
/** Permissions a client-level role may never carry: they act on the whole network. */
export const TENANT_FORBIDDEN = Object.freeze(['tenant.create', 'tenant.delete', 'policy.global.edit', 'plugins.global.edit', 'users.global.manage'])

/**
 * Check a custom role list. Messages are in Portuguese, Studio shows them as they are.
 * @returns {string[]} problems; empty means acceptable.
 */
export function customRolesProblems(list) {
  if (!Array.isArray(list)) return ['custom: precisa ser uma lista de papéis']
  if (list.length > MAX_CUSTOM_ROLES) return [`no máximo ${MAX_CUSTOM_ROLES} papéis personalizados`]
  const problems = []
  const builtin = new Set([...Object.keys(GLOBAL_ROLES), ...Object.keys(TENANT_ROLES)])
  const seen = new Set()
  list.forEach((r, i) => {
    const at = `papel ${i + 1}`
    if (!isPlainObject(r)) { problems.push(`${at}: precisa ser um objeto`); return }
    const name = typeof r.id === 'string' ? r.id : at
    if (typeof r.id !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(r.id)) problems.push(`${at}: id inválido (minúsculas, números e _, 2 a 40 caracteres, começando por letra)`)
    else if (builtin.has(r.id)) problems.push(`${name}: id reservado por um papel da plataforma`)
    else if (seen.has(r.id)) problems.push(`${name}: id repetido`)
    else seen.add(r.id)
    if (typeof r.label !== 'string' || !r.label.trim() || r.label.length > 60) problems.push(`${name}: nome de 1 a 60 caracteres`)
    if (r.scope !== 'global' && r.scope !== 'tenant') problems.push(`${name}: escopo precisa ser global ou tenant`)
    if (!isStringList(r.grants) || !r.grants.length) { problems.push(`${name}: informe ao menos uma permissão`); return }
    for (const g of r.grants) {
      if (g === '*') problems.push(`${name}: a permissão * é exclusiva do administrador da plataforma`)
      else if (g.endsWith('.*') ? !PERMISSIONS.some(p => p.startsWith(g.slice(0, -1))) : !PERMISSIONS.includes(g)) problems.push(`${name}: permissão desconhecida: ${g}`)
      else if (r.scope === 'tenant') {
        const bad = TENANT_FORBIDDEN.find(f => grantMatches(g, f))
        if (bad) problems.push(`${name}: ${g} inclui ${bad}, que um papel de cliente não pode ter`)
      }
    }
  })
  return problems
}

/** Every tenant this user can at least read. */
export function visibleTenantIds(user, allTenantIds) {
  if (!user) return []
  if (user.globalRole && can(user, 'tenant.read', '__any__')) return allTenantIds
  return allTenantIds.filter(id => can(user, 'tenant.read', id))
}

// ── run-time policy ──────────────────────────────────────────────────────────

export let DEFAULT_GLOBAL_POLICY = Object.freeze({
  /** Model ids an agent may run on. The first is the default tier "small". */
  allowedModels: ['deepseek-flash', 'deepseek-v4-pro'],
  /** The two tiers an agent names (`tier`), mapped to models. */
  tiers: { small: 'deepseek-flash', large: 'deepseek-v4-pro' },
  /** Tool names no client may use. Trailing `*` matches a prefix. */
  deniedTools: [],
  /** Plugin ids no client may enable. */
  deniedPlugins: [],
  /** Hard ceiling on what any client may set as its monthly budget. */
  maxMonthlyBudgetUsd: 100,
  /** Budget a client gets when its local policy names none. */
  defaultMonthlyBudgetUsd: 20,
  /** Hard ceiling on model steps (LLM calls) per turn. */
  maxStepsPerTurn: 6,
  /** Hosts declarative HTTP tools may call. Empty = any public host; localhost always needs allowPrivateUrls. */
  egressAllowlist: [],
  allowPrivateUrls: false,
  /** Reasoning effort sent to DeepSeek. Low keeps conversational turns cheap. */
  reasoningEffort: 'low',
  /** Every version needs an approver (`tenant.release.approve`) before customers see it. */
  requireReleaseReview: false,
  /** Whether a client MAY let the author approve their own version. False forbids it everywhere. */
  allowSelfApproval: true,
  /**
   * Where a published part goes without asking again. `stable` is everyone;
   * `alpha` / `beta` are a slice of `releasePercent`. A client may only shrink this.
   */
  releaseTrack: 'stable',
  releasePercent: 100,
  /**
   * How Studio publishes. `simple`: one button, every saved change goes out
   * together as the next version. `advanced`: each part has
   * its own branch, and a version is a cut of the parts you pick; the rest
   * stays saved for a later cut. A preference, not a limit: a client may pick
   * either, and the API accepts both shapes in both modes.
   */
  releaseMode: 'simple',
})

/**
 * Point the model defaults at the provider catalog (config/providers.yaml):
 * every model whose key is set, and the tiers it picked. A stored global
 * policy that names its own models still wins.
 * @param {{ allowedModels: string[], tiers: { small?: string, large?: string } }} models
 */
export function setModelDefaults({ allowedModels, tiers }) {
  if (!allowedModels?.length) return
  const small = tiers?.small ?? allowedModels[0]
  DEFAULT_GLOBAL_POLICY = Object.freeze({ ...DEFAULT_GLOBAL_POLICY, allowedModels: [...allowedModels], tiers: { small, large: tiers?.large ?? small } })
}

/** Tools every agent keeps whatever the policy says: inert, transcript-only. */
export const ALWAYS_ALLOWED_TOOLS = Object.freeze(['transfer_to_agent'])

/** The tool an agent searches its knowledge base with. The core offers it by default; the knowledge plugin implements it. */
export const KNOWLEDGE_TOOL = 'knowledge_search'

export function patternMatches(pattern, name) {
  return pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name
}
export const anyMatch = (patterns, name) => (patterns ?? []).some(p => patternMatches(p, name))

const intersect = (a, b) => (b && b.length ? a.filter(x => b.includes(x)) : a)

/** Reasoning effort levels, cheapest first. A client may lower the global level, never raise it. */
export const REASONING_EFFORTS = Object.freeze(['off', 'low', 'medium', 'high', 'max'])
const lowerEffort = (g, l) => {
  const gi = REASONING_EFFORTS.indexOf(g)
  const li = REASONING_EFFORTS.indexOf(l)
  return li >= 0 && (gi < 0 || li < gi) ? l : g
}

/**
 * The egress allowlist is the one field where "empty" means "wider" (any
 * public host), so a plain intersection is not enough: a client list that
 * shares no host with the global one must not collapse to "anything".
 */
function narrowEgress(globalList, localList) {
  if (!localList?.length) return globalList
  if (!globalList.length) return localList
  const both = localList.filter(h => globalList.includes(h))
  return both.length ? both : globalList
}
const minDefined = (...xs) => Math.min(...xs.filter(x => typeof x === 'number' && Number.isFinite(x)))

const RELEASE_TRACKS = ['stable', 'alpha', 'beta']
export const RELEASE_MODES = Object.freeze(['simple', 'advanced'])
const releaseExposure = (track, percent) => (track === 'alpha' || track === 'beta' ? percent : 100)
/** Automatic delivery: the local choice when it reaches no more people than the network cap. */
function narrowRelease(global, local) {
  const gTrack = RELEASE_TRACKS.includes(global.releaseTrack) ? global.releaseTrack : 'stable'
  const gPercent = gTrack === 'stable' ? 100 : (Number.isInteger(global.releasePercent) ? global.releasePercent : 100)
  const track = RELEASE_TRACKS.includes(local.releaseTrack) ? local.releaseTrack : gTrack
  const percent = track === 'stable' ? 100 : (Number.isInteger(local.releasePercent) ? local.releasePercent : (track === gTrack ? gPercent : 10))
  if (releaseExposure(track, percent) > releaseExposure(gTrack, gPercent)) return { releaseTrack: gTrack, releasePercent: gPercent }
  return { releaseTrack: track, releasePercent: percent }
}

/**
 * Combine the global and local layers. Monotonic: every field is the narrower of the two.
 * @param {typeof DEFAULT_GLOBAL_POLICY} global
 * @param {Partial<typeof DEFAULT_GLOBAL_POLICY> & { monthlyBudgetUsd?: number, lockedPlugins?: string[] }} local
 */
export function effectivePolicy(global, local = {}) {
  const g = { ...DEFAULT_GLOBAL_POLICY, ...global }
  const allowedModels = intersect(g.allowedModels, local.allowedModels)
  return Object.freeze({
    allowedModels,
    tiers: Object.fromEntries(Object.entries(g.tiers).map(([tier, model]) => [tier, allowedModels.includes(model) ? model : allowedModels[0]])),
    deniedTools: [...new Set([...(g.deniedTools ?? []), ...(local.deniedTools ?? [])])],
    deniedPlugins: [...new Set([...(g.deniedPlugins ?? []), ...(local.deniedPlugins ?? [])])],
    monthlyBudgetUsd: minDefined(local.monthlyBudgetUsd ?? g.defaultMonthlyBudgetUsd, g.maxMonthlyBudgetUsd),
    maxStepsPerTurn: minDefined(local.maxStepsPerTurn ?? g.maxStepsPerTurn, g.maxStepsPerTurn),
    egressAllowlist: narrowEgress(g.egressAllowlist ?? [], local.egressAllowlist),
    allowPrivateUrls: g.allowPrivateUrls && local.allowPrivateUrls !== false,
    reasoningEffort: lowerEffort(g.reasoningEffort, local.reasoningEffort),
    lockedPlugins: local.lockedPlugins ?? [],
    requireReleaseReview: g.requireReleaseReview === true || local.requireReleaseReview === true,
    // Opt-in on both layers: four eyes unless the client explicitly allows otherwise.
    allowSelfApproval: g.allowSelfApproval !== false && local.allowSelfApproval === true,
    ...narrowRelease(g, local),
    releaseMode: RELEASE_MODES.includes(local.releaseMode) ? local.releaseMode : RELEASE_MODES.includes(g.releaseMode) ? g.releaseMode : 'simple',
  })
}

/**
 * Validate a local policy edit against the global layer, so Studio can say
 * exactly why a value was refused instead of silently clamping it.
 * @returns {string[]} problems; empty means acceptable.
 */
export function validateLocalPolicy(global, local) {
  const g = { ...DEFAULT_GLOBAL_POLICY, ...global }
  if (!isPlainObject(local)) return ['a política precisa ser um objeto']
  const problems = []
  for (const k of Object.keys(local)) if (!LOCAL_POLICY_KEYS.includes(k)) problems.push(`campo de política desconhecido: ${k}`)
  for (const k of ['allowedModels', 'deniedTools', 'deniedPlugins', 'egressAllowlist', 'lockedPlugins']) {
    if (local[k] !== undefined && !isStringList(local[k])) problems.push(`${k}: lista de textos`)
  }
  if (local.monthlyBudgetUsd !== undefined && !isNonNegative(local.monthlyBudgetUsd)) problems.push('monthlyBudgetUsd: número maior ou igual a zero')
  if (local.maxStepsPerTurn !== undefined && !isPositiveInt(local.maxStepsPerTurn)) problems.push('maxStepsPerTurn: inteiro maior que zero')
  if (local.allowPrivateUrls !== undefined && typeof local.allowPrivateUrls !== 'boolean') problems.push('allowPrivateUrls: verdadeiro ou falso')
  if (local.reasoningEffort !== undefined && !REASONING_EFFORTS.includes(local.reasoningEffort)) problems.push(`reasoningEffort: um de ${REASONING_EFFORTS.join(', ')}`)
  for (const k of ['requireReleaseReview', 'allowSelfApproval']) if (local[k] !== undefined && typeof local[k] !== 'boolean') problems.push(`${k}: verdadeiro ou falso`)
  if (local.releaseTrack !== undefined && !RELEASE_TRACKS.includes(local.releaseTrack)) problems.push('releaseTrack: stable, alpha ou beta')
  if (local.releasePercent !== undefined && !(Number.isInteger(local.releasePercent) && local.releasePercent >= 1 && local.releasePercent <= 100)) problems.push('releasePercent: inteiro de 1 a 100')
  if (local.releaseMode !== undefined && !RELEASE_MODES.includes(local.releaseMode)) problems.push('releaseMode: simple ou advanced')
  if (problems.length) return problems

  if (local.allowedModels?.length && !local.allowedModels.some(m => g.allowedModels.includes(m))) problems.push('nenhum dos modelos escolhidos é permitido pela política global')
  for (const m of local.allowedModels ?? []) if (!g.allowedModels.includes(m)) problems.push(`modelo ${m} não é permitido pela política global`)
  if (local.monthlyBudgetUsd > g.maxMonthlyBudgetUsd) problems.push(`orçamento mensal acima do teto global (US$ ${g.maxMonthlyBudgetUsd})`)
  if (local.maxStepsPerTurn > g.maxStepsPerTurn) problems.push(`passos por turno acima do teto global (${g.maxStepsPerTurn})`)
  if (local.allowPrivateUrls && !g.allowPrivateUrls) problems.push('URLs privadas estão bloqueadas pela política global')
  if (g.egressAllowlist.length) for (const h of local.egressAllowlist ?? []) if (!g.egressAllowlist.includes(h)) problems.push(`host ${h} fora da allowlist de egress global`)
  if (local.reasoningEffort && REASONING_EFFORTS.indexOf(local.reasoningEffort) > REASONING_EFFORTS.indexOf(g.reasoningEffort)) problems.push(`reasoningEffort acima do nível global (${g.reasoningEffort})`)
  if (local.requireReleaseReview === false && g.requireReleaseReview) problems.push('a rede exige revisão de versões')
  if (local.allowSelfApproval && g.allowSelfApproval === false) problems.push('a rede proíbe que o autor aprove a própria versão')
  if (local.releaseTrack !== undefined || local.releasePercent !== undefined) {
    const capTrack = RELEASE_TRACKS.includes(g.releaseTrack) ? g.releaseTrack : 'stable'
    const capPct = capTrack === 'stable' ? 100 : g.releasePercent
    const track = local.releaseTrack ?? capTrack
    const percent = track === 'stable' ? 100 : (local.releasePercent ?? capPct)
    if (RELEASE_TRACKS.includes(track) && releaseExposure(track, percent) > releaseExposure(capTrack, capPct)) problems.push('a entrega automática passa do teto da rede')
  }
  return problems
}

/**
 * Shape check of the GLOBAL policy. Every client inherits it, so one wrong
 * type (a string budget, a list given as text) would break or unbound all of them.
 * @returns {string[]} problems; empty means acceptable.
 */
export function validateGlobalPolicy(policy) {
  if (!isPlainObject(policy)) return ['a política precisa ser um objeto']
  const p = []
  for (const k of Object.keys(policy)) if (!(k in DEFAULT_GLOBAL_POLICY)) p.push(`campo de política desconhecido: ${k}`)
  for (const k of ['allowedModels', 'deniedTools', 'deniedPlugins', 'egressAllowlist']) if (k in policy && !isStringList(policy[k])) p.push(`${k}: lista de textos`)
  if ('allowedModels' in policy && isStringList(policy.allowedModels) && !policy.allowedModels.length) p.push('allowedModels: pelo menos um modelo')
  if ('tiers' in policy && !(isPlainObject(policy.tiers) && Object.values(policy.tiers).every(v => typeof v === 'string'))) p.push('tiers: objeto nível → modelo')
  for (const k of ['maxMonthlyBudgetUsd', 'defaultMonthlyBudgetUsd']) if (k in policy && !isNonNegative(policy[k])) p.push(`${k}: número maior ou igual a zero`)
  if ('maxStepsPerTurn' in policy && !isPositiveInt(policy.maxStepsPerTurn)) p.push('maxStepsPerTurn: inteiro maior que zero')
  if ('allowPrivateUrls' in policy && typeof policy.allowPrivateUrls !== 'boolean') p.push('allowPrivateUrls: verdadeiro ou falso')
  if ('reasoningEffort' in policy && !REASONING_EFFORTS.includes(policy.reasoningEffort)) p.push(`reasoningEffort: um de ${REASONING_EFFORTS.join(', ')}`)
  for (const k of ['requireReleaseReview', 'allowSelfApproval']) if (k in policy && typeof policy[k] !== 'boolean') p.push(`${k}: verdadeiro ou falso`)
  if ('releaseTrack' in policy && !RELEASE_TRACKS.includes(policy.releaseTrack)) p.push('releaseTrack: stable, alpha ou beta')
  if ('releasePercent' in policy && !(Number.isInteger(policy.releasePercent) && policy.releasePercent >= 1 && policy.releasePercent <= 100)) p.push('releasePercent: inteiro de 1 a 100')
  if ('releaseMode' in policy && !RELEASE_MODES.includes(policy.releaseMode)) p.push('releaseMode: simple ou advanced')
  return p
}

const LOCAL_POLICY_KEYS = Object.freeze(['allowedModels', 'deniedTools', 'deniedPlugins', 'monthlyBudgetUsd', 'maxStepsPerTurn', 'egressAllowlist', 'allowPrivateUrls', 'reasoningEffort', 'lockedPlugins', 'requireReleaseReview', 'allowSelfApproval', 'releaseTrack', 'releasePercent', 'releaseMode'])
const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v)
const isStringList = v => Array.isArray(v) && v.every(x => typeof x === 'string')
const isNonNegative = v => typeof v === 'number' && Number.isFinite(v) && v >= 0
const isPositiveInt = v => Number.isInteger(v) && v >= 1
