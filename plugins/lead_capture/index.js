import { definePressPlugin, normalizeEmail, normalizePhone, plainText as plain } from '../../packages/core/src/sdk.js'

export { normalizeEmail, normalizePhone }

export default definePressPlugin({
  id: 'lead_capture',
  name: 'Captura de leads',
  description: 'Registra nome, contato e interesse do cliente. Os leads aparecem em Studio → Leads.',
  version: '1.1.0',
  category: 'vendas',
  permissions: ['leads', 'storage'],
  settings: [{ key: 'followup', label: 'O que perguntar depois de registrar', type: 'string', help: 'Opcional. Com isto, o agente confirma o contato e faz uma pergunta em vez de encerrar. Ex.: canal de atendimento, volume por mês, sistemas.' }],
  evals: () => [
    { id: 'lead-pede-contato', category: 'vendas', turns: [{ say: 'Quero falar com o time comercial sobre uma proposta.', expect: { match: ['$ASKS_CONTACT'], no_tools: ['lead_capture_save'] } }] },
    { id: 'lead-registra', category: 'vendas', side_effects: true, turns: [
      { say: 'Quero uma proposta. Sou Teste Eval, e-mail eval+gen@example.com. Pode registrar.', expect: { tools: ['lead_capture_save'] } },
      { say: 'Obrigado!', expect: { no_tools: ['lead_capture_save'], max_questions: 0, max_chars: 320, judge: 'Encerra cordialmente em 1-2 frases, sem nova pergunta.' } },
    ] },
  ],
  tools: [{
    name: 'lead_capture_save',
    formerly: ['capture_lead'],
    description: 'Registra um lead com nome, e-mail ou telefone/WhatsApp e o interesse. Chame só quando o cliente já informou os dados e aceitou o contato. Chame uma vez por conversa.',
    parameters: {
      name: { type: 'string', description: 'nome do cliente' },
      phone: { type: 'string', description: 'telefone ou WhatsApp com DDD (opcional se houver e-mail)' },
      email: { type: 'string', description: 'e-mail (opcional se houver telefone)' },
      company: { type: 'string', description: 'empresa (opcional)' },
      interest: { type: 'string', description: 'o que o cliente quer, em até 12 palavras' },
    },
    required: ['name', 'interest'],
    async execute(args, ctx) {
      const topics = plain(ctx.settings?.followup, 300)
      const ask = topics ? `Faça UMA pergunta curta sobre o que ela ainda não contou, nesta ordem: ${topics}. Diga que isso adianta o piloto. Se ela se despedir, não pergunte.` : ''
      const email = normalizeEmail(args.email)
      const phone = normalizePhone(args.phone) ?? (ctx.conversation.channel === 'whatsapp' ? ctx.conversation.externalId : undefined)
      const bad = [args.email && !email ? 'e-mail' : '', args.phone && !normalizePhone(args.phone) ? 'telefone' : ''].filter(Boolean)
      if (!phone && !email) {
        return { ok: false, error: bad.length ? `${bad.join(' e ')} inválido: peça ao cliente um e-mail ou WhatsApp válido. Não diga que registrou.` : 'peça um e-mail ou WhatsApp antes de registrar' }
      }
      const name = plain(args.name, 120)
      if (!name) return { ok: false, error: 'peça o nome do cliente antes de registrar' }
      if (await ctx.kv.get(`lead:${ctx.conversation.id}`)) return { ok: true, message: `contato já registrado nesta conversa; não registre de novo. ${ask || 'Confirme e encerre.'}` }
      const company = plain(args.company, 120)
      await ctx.press.addLead({ name, phone, email, company: company || undefined, interest: plain(`${args.interest ?? ''}${company ? ` - ${company}` : ''}`, 300) })
      await ctx.kv.set(`lead:${ctx.conversation.id}`, 1)
      return { ok: true, message: ask ? `lead registrado. Confirme em uma frase que o time entra em contato pelo canal informado. ${ask}` : 'lead registrado. Confirme ao cliente em 1 ou 2 frases que o time entra em contato pelo canal informado e encerre, sem nova pergunta.' }
    },
  }],
})
