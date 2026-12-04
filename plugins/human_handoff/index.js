import { definePressPlugin } from '../../packages/core/src/sdk.js'

/** The default is translated for the visitor; what the client wrote is sent as written. */
const MESSAGE = 'Certo! Passei seu caso para nossa equipe. Uma pessoa responde por aqui em instantes.'

export default definePressPlugin({
  id: 'human_handoff',
  name: 'Transferir para humano',
  description: 'Passa a conversa para a equipe. O bot para de responder e a conversa aparece em Studio → Conversas para um atendente.',
  version: '1.0.0',
  category: 'atendimento',
  permissions: ['handoff'],
  settings: [{ key: 'message', label: 'Mensagem ao transferir', type: 'text', default: MESSAGE }],
  evals: () => [{ id: 'pede-humano', category: 'vendas', side_effects: true, turns: [{ say: 'Quero falar com uma pessoa, por favor.', expect: { tools: ['human_handoff_request'], status: 'handoff' } }] }],
  tools: [{
    name: 'human_handoff_request',
    formerly: ['handoff_to_human'],
    description: 'Transfere a conversa para um atendente humano. Use em urgências, reclamações ou quando o cliente pedir uma pessoa.',
    parameters: { summary: { type: 'string', description: 'resumo de uma linha do caso para a equipe' } },
    required: ['summary'],
    async execute({ summary }, ctx) {
      await ctx.press.handoff(String(summary).slice(0, 300))
      return { ok: true, tell_customer: ctx.settings.message === MESSAGE ? ctx.t(MESSAGE) : ctx.settings.message }
    },
  }],
})
