import { definePressPlugin, PRODUCT } from '../../packages/core/src/sdk.js'

/** The default is translated for the visitor; what the client wrote is sent as written. */
const CLOSED = 'Nossa equipe está fora do horário agora, mas pode deixar sua mensagem que respondemos assim que abrirmos.'

function openNow(s) {
  const tz = s.timezone || PRODUCT.timezone
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23', weekday: 'short' })
    .formatToParts(new Date()).map(p => [p.type, p.value]))
  const hour = Number(parts.hour)
  const weekend = parts.weekday === 'Sat' || parts.weekday === 'Sun'
  if (s.weekdays_only && weekend) return false
  return hour >= Number(s.open_hour ?? 8) && hour < Number(s.close_hour ?? 18)
}

export default definePressPlugin({
  id: 'business_hours',
  name: 'Horário de atendimento',
  description: 'Sabe se a equipe está disponível agora. Opcionalmente responde fora do horário sem gastar modelo.',
  version: '1.0.0',
  category: 'atendimento',
  settings: [
    { key: 'timezone', label: 'Fuso horário', type: 'string', default: PRODUCT.timezone },
    { key: 'open_hour', label: 'Abre às (hora)', type: 'number', default: 8 },
    { key: 'close_hour', label: 'Fecha às (hora)', type: 'number', default: 18 },
    { key: 'weekdays_only', label: 'Só dias úteis', type: 'boolean', default: false },
    { key: 'auto_reply_closed', label: 'Responder automaticamente fora do horário', type: 'boolean', default: false },
    { key: 'closed_message', label: 'Mensagem fora do horário', type: 'text', default: CLOSED },
  ],
  tools: [{
    name: 'business_hours_status',
    description: 'Diz se a equipe humana está em horário de atendimento agora.',
    parameters: {},
    execute(_a, ctx) { return { open: openNow(ctx.settings), hours: `${ctx.settings.open_hour}h-${ctx.settings.close_hour}h`, timezone: ctx.settings.timezone } },
  }],
  hooks: {
    inbound(_text, ctx) {
      if (ctx.settings.auto_reply_closed && !openNow(ctx.settings)) return { reply: ctx.settings.closed_message === CLOSED ? ctx.t(CLOSED) : ctx.settings.closed_message }
      return undefined
    },
  },
})
