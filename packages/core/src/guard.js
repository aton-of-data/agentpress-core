/**
 * The execution guard: the second, independent enforcement layer.
 *
 * Agent setup already made the forbidden tools vanish (`ctx.tools.restrict`).
 * This guard re-checks every call at execution time from the roster — a source
 * the model cannot influence — so a bug in one layer alone is not enough.
 * `ctx.tools.guard` is monotonic: no other listener can turn a denial back.
 *
 * Default-deny: a call from a session that is not a press conversation is
 * refused outright. The press profile mounts no console and no shipped preset,
 * so there is no legitimate caller outside the roster.
 *
 * @module
 */

import { existsSync } from 'node:fs'
import { ALWAYS_ALLOWED_TOOLS } from './policy.js'
import { sessionIdOf } from './plugins.js'
import { PRODUCT } from './product.js'

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ runtime: import('./runtime.js').TurnRuntime, registry: import('./plugins.js').PluginRegistry, store: import('./pgstore.js').PgStore, killFile: string }} deps
 */
export function installGuard(ctx, { runtime, registry, store, killFile, telemetry }) {
  /** Every refusal is a security-relevant fact: record it on the run's span (or alone, outside the roster). */
  const check = exec => {
    const why = decide(exec)
    if (why) {
      const e = runtime.binding(sessionIdOf(exec.agent))
      const fields = { level: 'warn', status: 'denied', tool: exec.name, attrs: { reason: why } }
      if (e?.run?.span) e.run.span.event('guard.denied', fields)
      else telemetry?.event('guard.denied', { ...fields, tenantId: e?.tenantId, sessionId: sessionIdOf(exec.agent), agentSlug: e?.agentSlug })
    }
    return why
  }
  ctx.effect(() => ctx.tools.guard(check))
  function decide(exec) {
    // Synchronous existsSync on purpose: a KILL written a millisecond ago must stop the NEXT call.
    if (existsSync(killFile)) return `plataforma pausada: ${killFile} existe. Nenhuma ferramenta roda até um operador removê-lo.`
    const e = runtime.binding(sessionIdOf(exec.agent))
    if (!e) return `${exec.name} recusada: chamada fora de uma conversa de cliente do ${PRODUCT.name}.`
    const tenant = store.getTenant(e.tenantId)
    if (!tenant || tenant.status !== 'active') return `${exec.name} recusada: cliente pausado.`
    if (e.steps > e.maxSteps) return `limite de ${e.maxSteps} passos por mensagem atingido. Responda ao cliente agora com o que já tem.`
    if (ALWAYS_ALLOWED_TOOLS.includes(exec.name)) return undefined
    if (!e.tools.has(exec.name)) return `${exec.name} não faz parte das ferramentas do agente ${e.agentSlug} deste cliente.`
    const policy = registry.policyFor(tenant)
    if (registry.toolDenied(policy, exec.name)) return `${exec.name} foi bloqueada pela política.`
    return undefined
  }
}
