import { definePressPlugin, taskCard, utcStamp } from '../../packages/core/src/sdk.js'
import { AGENT_LANES, drain, runOnce } from './logic.js'

const deps = { press: null }

export default definePressPlugin({
  id: 'kanban',
  name: 'Quadro',
  description: 'Cards atribuídos a um agente. O agente começa sozinho, relata e move o card. A conversa da tarefa não aparece na caixa de entrada.',
  version: '1.0.0',
  category: 'operação',
  permissions: [],
  tools: [
    {
      name: 'kanban_report',
      description: 'Grava uma linha de relato no card desta tarefa, para a pessoa que opera o quadro. Chame ao terminar cada tentativa.',
      parameters: { text: { type: 'string', description: 'uma linha: o que aconteceu' } },
      required: ['text'],
      async execute(args, ctx) {
        const found = await taskCard(deps.press.store, ctx)
        if (found.error) return found
        const text = String(args.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)
        if (!text) return { error: 'relato vazio' }
        await deps.press.store.updateCard(ctx.tenant.id, found.card.id, { report: text })
        await deps.press.store.addCardEvent(ctx.tenant.id, found.card.id, 'report', { text })
        return { ok: true }
      },
    },
    {
      name: 'kanban_move',
      description: 'Move o card desta tarefa para waiting (ainda vai tentar), done (concluído) ou failed (encerra sem sucesso).',
      parameters: {
        lane: { type: 'string', description: 'waiting, done ou failed' },
        reason: { type: 'string', description: 'uma linha, opcional' },
      },
      required: ['lane'],
      async execute(args, ctx) {
        const found = await taskCard(deps.press.store, ctx)
        if (found.error) return found
        const lane = String(args.lane ?? '')
        if (!AGENT_LANES.includes(lane)) return { error: 'coluna inválida: use waiting, done ou failed' }
        const refused = deps.press.registry.cardHooksFor(deps.press.store.getTenant(ctx.tenant.id)).map(h => h.refuseMove?.(found.card, lane)).find(Boolean)
        if (refused) return { error: refused }
        const reason = String(args.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)
        const patch = {
          lane, lockedUntil: null, nextRunAt: null, ...(reason ? { report: reason } : {}),
          // An e-mail just sent already chose when to come back.
          ...(lane === 'waiting' ? { nextRunAt: found.card.lane === 'waiting' && found.card.next_run_at ? found.card.next_run_at : utcStamp(Date.now() + (found.card.retry_minutes || 1440) * 60_000) } : {}),
        }
        await deps.press.store.updateCard(ctx.tenant.id, found.card.id, patch)
        await deps.press.store.addCardEvent(ctx.tenant.id, found.card.id, 'move', { lane, reason: reason || undefined })
        return { ok: true, lane }
      },
    },
  ],
  setup(ctx) {
    deps.press = ctx.press
    if (ctx.press.registerJob) ctx.effect(() => ctx.press.registerJob('kanban', opts => drain(ctx.press, opts)))
    // With an external clock (Vercel Cron) there is no timer: a suspended instance would claim work and freeze on it.
    if (process.env.CRON_SECRET || process.env.PRESS_CRON_SECRET) return
    const timer = setInterval(() => { void runOnce(ctx.press).catch(e => ctx.logger?.warn?.('kanban: %s', e?.message ?? e)) }, 15_000)
    if (timer.unref) timer.unref()
    ctx.effect(() => () => clearInterval(timer))
  },
})
