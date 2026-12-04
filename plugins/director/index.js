import { definePressPlugin } from '../../packages/core/src/sdk.js'
import { enforceContracts, matchPlay } from './logic.js'

const json = (key, label, help, dflt) => ({ key, label, type: 'json', default: dflt, help })

export default definePressPlugin({
  id: 'director',
  name: 'Respostas fechadas',
  description: 'Responde sem chamar o modelo perguntas cuja resposta é fixa e, depois do modelo, tira abertura vazia e acrescenta a frase que a resposta prometeu.',
  version: '1.0.0',
  category: 'custo',
  permissions: ['answer:modify'],
  settings: [
    json('plays', 'Respostas fechadas', 'Lista de { id, all: [["a","b"],["c"]], none: ["x"], starts: ["hmm"], reply }. Cada grupo de all precisa de uma das frases; "*" no fim aceita prefixo; none veta. A primeira que casar responde. Máximo de 60.', []),
    json('openings', 'Aberturas removidas', 'Frases como "claro" ou "great question" que, seguidas de pontuação, são cortadas do começo da resposta.', []),
    json('rewrites', 'Trocas de frase', 'Lista de { from, to }: a frase vira o texto, sem diferenciar acento nem maiúscula.', []),
    json('contact_line', 'Frase depois de um contato', '{ text, unless: [frases], max_words, max_chars }: acrescentada à resposta curta quando o cliente colou um e-mail.', {}),
    json('promise', 'Frase prometida', '{ when: [frases na pergunta], unless: [frases na pergunta], present: [{ any: [...] } ou { before: [...], after: [...], within }], add, max_words, max_chars }: se a pergunta cita um item de when e a resposta não diz o que present pede, add entra antes da pergunta final.', {}),
  ],
  hooks: {
    inbound(text, ctx) {
      if (ctx.conversation?.channel === 'task') return undefined
      const play = matchPlay(text, ctx.settings?.plays)
      if (!play) return undefined
      ctx.log?.('director: play %s', play.id)
      return { reply: play.text }
    },
    outbound(reply, ctx, turn) {
      if (ctx.conversation?.channel === 'task') return undefined
      const s = ctx.settings ?? {}
      const out = enforceContracts(turn?.text, reply, { openings: s.openings, rewrites: s.rewrites, contact_line: s.contact_line, promise: s.promise })
      return out !== reply ? out : undefined
    },
  },
})
