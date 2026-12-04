import { definePressPlugin } from '../../packages/core/src/sdk.js'

/** One or more greeting words and nothing else: "oi", "oi, tudo bem?", "boa tarde! tudo certo?". */
const GREETING = /^\s*(?:(?:oi+|ol[aá]|opa|e[ai]+|bom dia|boa tarde|boa noite|hello|hi|hey|hola|tudo (?:bem|bom|certo|joia)|td bem|como vai(?: voc[eê])?|beleza|blz)[\s!.?,😀-🙏]*)+$/iu

export { GREETING }

export default definePressPlugin({
  id: 'greeting',
  name: 'Saudação sem custo',
  description: 'Responde um "oi" de primeiro contato com a mensagem de boas-vindas do tema, sem chamar o modelo.',
  version: '1.0.0',
  category: 'custo',
  defaultEnabled: true,
  evals: spec => (spec.theme?.welcome ? [{ id: 'saudacao-gratis', category: 'roteamento', turns: [{ say: 'oi, tudo bem?', expect: { route: '^hook:', max_llm_calls: 0 } }] }] : []),
  hooks: {
    inbound(text, ctx) {
      if (!GREETING.test(text)) return undefined
      const welcome = ctx.spec?.theme?.welcome
      if (!welcome) return undefined
      const starters = ctx.spec?.theme?.starters ?? []
      return { reply: starters.length ? `${welcome}\n\n${ctx.t('Posso ajudar com:')}\n${starters.slice(0, 4).map(s => `• ${s}`).join('\n')}` : welcome }
    },
  },
})
