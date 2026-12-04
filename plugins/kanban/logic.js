import { utcStamp } from '../../packages/core/src/sdk.js'

export const LANES = Object.freeze(['backlog', 'doing', 'waiting', 'done', 'failed'])
/** Columns the agent may set. The worker owns `doing`; a person owns `backlog`. */
export const AGENT_LANES = Object.freeze(['waiting', 'done', 'failed'])

/** What the model reads at the start of a task turn. */
export function wakeText(card) {
  if (card.thread?.standing) return [`Card ${card.id}. Execução agendada.`, String(card.brief ?? '').slice(0, 2000), 'Há itens novos para avaliar. Ao terminar, chame kanban_report com uma linha.'].filter(Boolean).join('\n')
  const why = card.thread?.wake === 'reply'
    ? 'Chegou uma resposta nova no e-mail. Leia meetings_thread.'
    : card.thread?.wake === 'silence'
      ? `Ninguém respondeu. E-mails enviados: ${card.emails_sent} de ${card.max_attempts}.`
      : 'Primeira execução deste card.'
  return [
    `Card ${card.id}.`,
    `Título: ${card.title}`,
    card.brief ? `Briefing:\n${String(card.brief).slice(0, 2000)}` : '',
    why,
    card.report ? `Último relato: ${card.report}` : '',
    'Ao terminar, chame kanban_report com uma linha e kanban_move.',
  ].filter(Boolean).join('\n')
}

/**
 * What to do when the turn ends and the card is still `doing`.
 * A move the agent already made returns null. Emails are not counted here.
 * @returns {object | null}
 */
export function settleCard(card, result, now = Date.now()) {
  if (!card || card.lane !== 'doing') return null
  const thread = { ...(card.thread ?? {}) }
  const back = patch => ({ lockedUntil: null, ...patch })
  if (result?.error === 'budget') {
    return back({ lane: 'waiting', nextRunAt: utcStamp(now + 3_600_000), thread: { ...thread, errorStreak: 0 } })
  }
  if (result?.status === 'error' || result?.status === 'refused') {
    const streak = (thread.errorStreak ?? 0) + 1
    const nextThread = { ...thread, errorStreak: streak }
    // A standing card is a service: it slows down, it does not die in silence.
    if (thread.standing) return back({ lane: 'waiting', nextRunAt: utcStamp(now + Math.min(360, 15 * 2 ** (streak - 1)) * 60_000), thread: nextThread, report: `Falhou ${streak}x seguida(s): ${String(result.error || 'o agente não respondeu').slice(0, 200)}` })
    if (streak >= 3) return back({ lane: 'failed', nextRunAt: null, thread: nextThread, report: String(result.error || result.reply || 'o agente falhou').slice(0, 300) })
    return back({ lane: 'waiting', nextRunAt: utcStamp(now + 15 * 60_000), thread: nextThread })
  }
  if (thread.standing) return back({ lane: 'waiting', nextRunAt: null, thread: { ...thread, errorStreak: 0 } })
  if (thread.noEmail) return back({ lane: 'failed', nextRunAt: null, report: card.report || 'Lead sem e-mail. O agente não insiste.' })
  if ((card.emails_sent ?? 0) >= (card.max_attempts ?? 1)) {
    return back({ lane: 'failed', nextRunAt: null, report: card.report || 'Tentativas de e-mail esgotadas.' })
  }
  return back({ lane: 'waiting', nextRunAt: utcStamp(now + (card.retry_minutes || 1440) * 60_000), thread: { ...thread, errorStreak: 0 } })
}

/** Claim one due card and run its agent. @returns {Promise<boolean>} a card ran */
export async function runOnce(press) {
  const store = press.store
  const [card] = await store.claimDueCards({ limit: 1 })
  if (!card) return false
  await runCard(press, card)
  return true
}

/** Run due cards until none is left or the deadline is near (a cron tick). */
export async function drain(press, { deadline = Date.now() + 50_000, max = 20 } = {}) {
  let ran = 0
  // A card turn can take tens of seconds: do not start one with less than 30 s left.
  while (ran < max && Date.now() < deadline - 30_000 && await runOnce(press)) ran++
  return { ran }
}

const WAKE_LABEL = { first: 'primeira execução', reply: 'chegou resposta do lead', silence: 'sem resposta, nova tentativa' }

async function runCard(press, card) {
  const store = press.store
  const put = patch => store.updateCard(card.tenant_id, card.id, patch)
  const tenant = store.getTenant(card.tenant_id)
  if (!tenant || tenant.status !== 'active' || !press.registry.isEnabled(tenant, 'kanban')) {
    await put({ lane: 'backlog', lockedUntil: null, nextRunAt: null, report: 'Quadro desligado ou cliente pausado.' })
    return
  }
  if (card.thread?.hold) {
    await put({ lane: 'backlog', lockedUntil: null, nextRunAt: null })
    return
  }
  // A person is answering this lead by e-mail (Conversas): the agent waits to be given the thread back.
  if ((await store.findConversation?.(card.tenant_id, 'email', `card:${card.id}`))?.status === 'human') {
    await put({ lane: 'waiting', lockedUntil: null, nextRunAt: null })
    return
  }
  const spec = tenant.published ?? tenant.draft
  if (!(spec?.agents ?? []).some(a => a.slug === card.assignee_slug)) {
    await put({ lane: 'backlog', lockedUntil: null, nextRunAt: null, report: 'Publique o agente atribuído a este card.' })
    return
  }
  const release = press.tryAcquireTurn?.(tenant.id)
  if (press.tryAcquireTurn && !release) {
    await put({ lane: 'waiting', lockedUntil: null, nextRunAt: utcStamp(Date.now() + 30_000) })
    return
  }
  await store.addCardEvent(card.tenant_id, card.id, 'start', {
    agent: card.assignee_slug, why: WAKE_LABEL[card.thread?.wake] ?? (card.lane === 'doing' ? 'retomado após falha do worker' : 'execução agendada'),
  })
  let result
  try {
    result = await press.runtime.runTurn({
      tenant, channel: 'task', externalId: `card:${card.id}`, contactName: card.title,
      agentSlug: card.assignee_slug, text: wakeText(card),
    })
  } catch (e) {
    result = { status: 'error', error: String(e?.message ?? e).slice(0, 300) }
  } finally {
    release?.()
  }
  await store.addCardEvent(card.tenant_id, card.id, 'run', {
    runId: result?.runId ?? null, status: result?.status ?? null,
    reply: result?.reply ? String(result.reply).slice(0, 800) : undefined,
    error: result?.error ? String(result.error).slice(0, 300) : undefined,
  })
  const fresh = await store.getCard(card.tenant_id, card.id)
  if (result?.conversationId && fresh && fresh.conversation_id !== result.conversationId) await put({ conversationId: result.conversationId })
  const patch = settleCard(fresh, result)
  if (patch) {
    await put(patch)
    await store.addCardEvent(card.tenant_id, card.id, 'settle', { lane: patch.lane, status: result?.status ?? null })
  } else await put({ lockedUntil: null })
}
