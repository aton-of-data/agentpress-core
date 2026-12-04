import { definePressPlugin, PRODUCT } from '../../packages/core/src/sdk.js'

export default definePressPlugin({
  id: 'datetime',
  name: 'Data e hora',
  description: 'Informa data, hora e dia da semana no fuso do cliente, para converter "amanhã" ou "sexta" em datas.',
  version: '1.0.0',
  category: 'utilidades',
  settings: [{ key: 'timezone', label: 'Fuso horário', type: 'string', default: PRODUCT.timezone }],
  tools: [{
    name: 'datetime_now',
    formerly: ['current_datetime'],
    description: 'Data e hora atuais no fuso do negócio, com o dia da semana e as datas dos próximos 7 dias.',
    parameters: {},
    execute(_args, ctx) {
      const tz = ctx.settings.timezone || PRODUCT.timezone
      const fmt = (d, o) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, ...o }).format(d)
      const iso = d => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
      const now = new Date()
      const next = Array.from({ length: 7 }, (_, i) => { const d = new Date(now.getTime() + (i + 1) * 86400000); return `${fmt(d, { weekday: 'long' })} ${iso(d)}` })
      return { timezone: tz, date: iso(now), time: fmt(now, { hour: '2-digit', minute: '2-digit' }), weekday: fmt(now, { weekday: 'long' }), next_days: next }
    },
  }],
})
