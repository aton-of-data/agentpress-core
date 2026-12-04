/**
 * The board protocol every plugin that works on cards shares: which card a task
 * turn belongs to, and the standing card of an agent that looks for work on its
 * own. Cards and findings live in pgstore.js; who runs a card is the kanban plugin.
 * @module
 */
import { createHash } from 'node:crypto'

/**
 * The one permanent card of a scout agent (tenders, prospecting). It sleeps in
 * `waiting` with no date and its plugin wakes it only when there is something to
 * judge, so a quiet day costs no model call. Moving it to Feito or Falhou pauses the scout.
 * @returns {Promise<object | undefined>} undefined while paused or without a published agent
 */
export async function standingCard(press, tenant, { name, title, brief, agentSlug }) {
  if (tenant.status !== 'active') return undefined
  if (!((tenant.published ?? tenant.draft)?.agents ?? []).some(a => a.slug === agentSlug)) return undefined
  const h = createHash('sha256').update(`${tenant.id}:${name}`).digest('hex')
  const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
  let card = await press.store.getCard(tenant.id, id)
  if (!card) {
    try {
      card = await press.store.addCard(tenant.id, { id, title, brief, assigneeSlug: agentSlug, source: 'standing', lane: 'waiting', nextRunAt: null, report: 'Procurando. O agente só roda quando há algo para avaliar.', thread: { standing: true } })
    } catch (e) { if (e?.code !== '23505') throw e; card = await press.store.getCard(tenant.id, id) }
  }
  return ['done', 'failed'].includes(card?.lane) ? undefined : card
}

/** Findings the agent was woken for and has not judged yet. */
export const batchOf = async (store, tenantId, kind, size) => (await store.listFindings(tenantId, kind, 'new', size)).filter(f => f.data.tries)

/**
 * Wake the standing card for the oldest findings. Each wake counts against them:
 * after `maxTries` they leave as `expired`, so a model that never answers cannot loop.
 * @returns {Promise<boolean>} the card was woken
 */
export async function offerBatch(store, tenantId, kind, card, { size = 10, maxTries = 2, expired = 'expired' } = {}) {
  if (!['backlog', 'waiting'].includes(card.lane) || card.next_run_at) return false
  let live = 0
  for (const f of await store.listFindings(tenantId, kind, 'new', size)) {
    const tries = Number(f.data.tries ?? 0)
    if (tries >= maxTries) await store.moveFinding(tenantId, kind, f.key, 'new', expired, {})
    else if (await store.moveFinding(tenantId, kind, f.key, 'new', 'new', { tries: tries + 1 })) live++
  }
  return live ? store.wakeCard(tenantId, card.id) : false
}

/** The card of this task turn, or `{ error }` the model can read. */
export async function taskCard(store, ctx) {
  if (ctx.conversation?.channel !== 'task') return { error: 'esta ferramenta só roda numa tarefa do quadro' }
  const ext = String(ctx.conversation?.externalId ?? '')
  if (!ext.startsWith('card:')) return { error: 'tarefa sem card' }
  const card = await store.getCard(ctx.tenant.id, ext.slice(5))
  if (!card) return { error: 'card não encontrado' }
  if (card.assignee_slug && ctx.agentSlug && card.assignee_slug !== ctx.agentSlug) return { error: 'card de outro agente' }
  return { card }
}
