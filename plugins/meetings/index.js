import { createHash } from 'node:crypto'
import { connectionToken, definePressPlugin, googleAccount, googleJson, pluginFetch, RateLimiter, renderEmail, taskCard, translator, utcStamp, PRODUCT, matchLocale } from '../../packages/core/src/sdk.js'
import {
  canSend,
  inboundIds, rfc822, sendGmail, templateFor, threadMessages,
} from './logic.js'
import { agendaPage, bookingUrl, eventIdOf, freeSlots, readPath } from './agenda.js'
import { cleanCnpj, cnpjWritten, lookupCnpj, validCnpj } from './company.js'
import { asksToStop, INTENTS, materialsOf, mergeProfile, missingOf, ownWords, priorityOf, PROFILE, profileText, routeOf, saidByLead, scoreOf } from './sdr.js'
import {
  cardIdFrom, deadAddress, eventMessages, forwardEmail, mailerOf, receivedEmail, resendMissing, sendBrief, sendInvite, sendResend, toSender, verifyWebhook, withResendEnv,
} from './resend.js'

const WEBHOOKS_PER_MINUTE = 120
const VISITS_PER_MINUTE = 30
const OPTED_OUT = 'O lead pediu para não ser contatado.'
const MAX_BODY = 1_000_000
const deps = { press: null, logger: null }

/** Why a card waits for a person to finish the setup. */
const HOLD_REPORT = Object.freeze({
  google: 'Conecte a Google Agenda em Plugins para o agente escrever ao lead.',
  approval: 'Pronto para escrever. Clique em Rodar agora para liberar este lead.',
  gmail: 'Conecte o Gmail no plugin Reuniões. Prospecção não sai pelo Resend, que proíbe e-mail a quem não pediu contato.',
  resend: 'Complete o Resend no plugin Reuniões para o agente escrever ao lead.',
})

const pull = ctx => (url, init = {}) => ctx.fetch(url, { ...init, signal: ctx.signal })

function num(v, dflt, lo, hi) {
  const n = Number(v)
  if (!Number.isFinite(n)) return dflt
  return Math.min(hi, Math.max(lo, Math.round(n)))
}

/** Gmail token, as a value the model can read when it fails. */
const gmailToken = async get => { try { return { token: await get() } } catch (e) { return { error: e.message } } }

const settingsOf = (press, tenant) => withResendEnv(tenant.slug, press.registry.settingsFor(tenant, 'meetings'))

/** The e-mail in the client's own theme, the one its agent runs on. */
const render = (ctx, template, data) => renderEmail({
  spec: ctx.spec ?? ctx.tenant.published ?? ctx.tenant.draft, slug: ctx.tenant.slug, publicUrl: deps.press.publicUrl,
}, template, data)

/**
 * How this client books: on the connected calendar, or with an invitation
 * mailed by Resend to the lead and to the person who gets the forwards.
 * @returns {'calendar' | 'invite' | undefined}
 */
function bookingOf(press, tenant, s) {
  if (press.calendar?.connected(tenant)) return 'calendar'
  return mailerOf(s) === 'resend' && s.resend_forward_to ? 'invite' : undefined
}

/** Times already promised to other leads: the only calendar there is without a connected one. */
async function bookedTimes(press, tenantId) {
  return (await press.store.listCards(tenantId)).map(c => c.thread?.booked).filter(Boolean)
}

/** The setup step that still blocks this client's e-mails, if any. */
function holdFor(press, tenant, s, thread) {
  if (thread?.mailer === 'gmail' && !s.oauth_refresh_token) return 'gmail'
  if (!bookingOf(press, tenant, s) || (mailerFor({ thread }, s) === 'gmail' && !s.oauth_refresh_token)) return 'google'
  return mailerFor({ thread }, s) === 'resend' && resendMissing(s).length ? 'resend' : null
}

/**
 * A card keeps the mailbox its conversation started in. Someone a scout agent found
 * never asked for mail: Resend's terms forbid writing to them, and it would cost the
 * account that carries everything else. Those go by Gmail or not at all.
 */
const mailerFor = (card, settings) => card.thread?.gmailThreadId || card.thread?.mailer === 'gmail' ? 'gmail' : mailerOf(settings)

/** A new lead becomes one card. The same lead never becomes two. */
export async function handleLead(press, { tenant, lead }) {
  if (!lead?.id) return
  if (!press.registry.isEnabled(tenant, 'meetings') || !press.registry.isEnabled(tenant, 'kanban')) return
  if (await press.store.getCardByLead(tenant.id, lead.id)) return
  const s = settingsOf(press, tenant)
  const email = lead.email || null
  // Found by the prospecting agent: what it saw on the company's site, checked by code.
  const prospect = lead.source === 'prospect' ? lead.prospect ?? {} : undefined
  const hold = email ? holdFor(press, tenant, s, prospect && { mailer: 'gmail' }) ?? (prospect && !prospect.autoSend ? 'approval' : null) : null
  const profile = mergeProfile({}, { name: lead.name, company: lead.company })
  const fromChat = !['manual', 'import', 'prospect'].includes(lead.source)
  try {
    await press.store.addCard(tenant.id, {
      title: `Contato: ${String(lead.name || (prospect && lead.company) || email || 'lead').slice(0, 160)}`,
      brief: [lead.name && `Nome: ${lead.name}`, email && `E-mail: ${email}`, lead.phone && `Telefone: ${lead.phone}`, lead.company && `Empresa: ${lead.company}`, lead.interest && `Interesse: ${lead.interest}`].filter(Boolean).join('\n'),
      assigneeSlug: s.agent_slug || 'agenda',
      source: 'lead',
      leadId: lead.id,
      // One reminder at most for someone who never wrote to us.
      maxAttempts: email ? Math.min(num(s.max_attempts, 3, 1, 10), prospect ? 2 : 10) : 1,
      retryMinutes: num(Number(s.retry_hours) * 60, 1440, 15, 10_080),
      lane: 'backlog',
      nextRunAt: hold ? null : utcStamp(Date.now() + (fromChat && email ? num(s.first_delay_minutes, 15, 0, 1440) * 60_000 : 0)),
      report: hold ? HOLD_REPORT[hold] : null,
      thread: {
        email, noEmail: !email, hold, wake: 'first', wokeIds: [], chat: lead.conversation_id ?? null,
        profile, score: scoreOf(profile), intent: 'unknown',
        // Added by a person or a list: they did not ask for this e-mail, and it must not say so.
        cold: !fromChat || undefined,
        ...(prospect ? { mailer: 'gmail', prospect: { site: prospect.site, evidence: prospect.evidence, angle: prospect.angle, niche: prospect.niche } } : {}),
      },
    })
  } catch (e) {
    if (e?.code !== '23505') throw e
  }
}

/** The lead's side and ours, and what the lead typed in it (the only source for a quote). */
async function conversationOf(press, ctx, card) {
  const chat = card.thread?.chat ? await press.store.listMessages(ctx.tenant.id, card.thread.chat, 30) : []
  let messages = []
  let inbound = []
  if (mailerFor(card, ctx.settings) === 'resend') {
    messages = eventMessages(await press.store.listCardEvents(ctx.tenant.id, card.id), ctx.settings.resend_from)
    inbound = messages.filter(m => m.from !== ctx.settings.resend_from && !m.auto)
  } else if (card.thread?.gmailThreadId) {
    const token = await ctx.accessToken()
    messages = threadMessages(await googleJson(pull(ctx), token, `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(card.thread.gmailThreadId)}?format=full`))
    const own = String(ctx.settings.oauth_account ?? '').toLowerCase()
    inbound = messages.filter(m => !(own && String(m.from).toLowerCase().includes(own)))
  }
  const clean = new Set(inbound)
  return {
    messages: messages.slice(-8).map(m => ({ ...m, text: clean.has(m) ? ownWords(m.text) : String(m.text).slice(0, 700) })),
    chat: chat.filter(m => ['user', 'assistant'].includes(m.role)).slice(-14).map(m => ({ from: m.role === 'user' ? 'lead' : 'site', text: String(m.text).slice(0, 400) })),
    // Not the site chat: "quero um piloto" is how people open a conversation, before they know what it is.
    said: inbound.map(m => ownWords(m.text)),
    inbound,
  }
}

const limitsOf = s => ({ minScore: num(s.min_score, 75, 0, 100), minConfidence: num(s.min_confidence, 80, 0, 100), minCapital: num(s.min_capital, 1_000_000, 0, 1e15) })

/** Where the SDR stands with this lead, in terms the model can act on. */
function standing(card, settings) {
  const { thread } = card
  const r = routeOf(thread, limitsOf(settings))
  const offer = String(settings.pilot_offer ?? '').trim()
  const next = {
    call: 'O e-mail de agora é o convite: confirme o que ele quer e diga que é só escolher o horário no botão. Sem novas perguntas.',
    quote: offer
      ? `Feche o piloto por e-mail, sem reunião. Resuma o escopo com as palavras dele e diga que as condições estão logo abaixo no e-mail: o sistema as inclui, não escreva valores nem prometa nada além. São: ${offer.slice(0, 1500)} Termine pedindo o de acordo dele. Se ele já deu o de acordo, agradeça e use kanban_move done.`
      : 'Feche o escopo por e-mail, sem reunião: canal, primeiro caso, sistemas, critério de sucesso e quando quer começar. Peça que ele confirme e diga que a proposta chega neste mesmo e-mail. Não fale de valor.',
    discover: r.size === 'small' ? 'Siga por e-mail. Não ofereça reunião a este lead.' : 'Continue entendendo o caso por e-mail. Não ofereça reunião ainda.',
  }[r.route]
  return {
    profile: thread?.profile ?? {}, score: r.score, priority: priorityOf(r.score), intent: thread?.intent ?? 'unknown',
    company: thread?.company ? { name: thread.company.name, active: thread.company.active, size: r.size, confidence: r.confidence } : { size: 'unknown' },
    missing: missingOf(thread?.profile).map(k => `${k} (${PROFILE[k].label})`),
    route: r.route, why: r.why, next, materials_sent: thread?.materials ?? [],
  }
}

/** Every e-mail also lives in Conversas, where a person can read the thread and step in. */
async function mirror(press, tenant, card, role, text, agentSlug) {
  // A copy: the e-mail already left or arrived, and its own record is the card's timeline.
  try {
    const conv = await press.store.getOrCreateConversation(tenant.id, 'email', `card:${card.id}`, card.thread?.profile?.name || card.thread?.email || card.title)
    await press.store.addMessage(tenant.id, conv.id, role, String(text).slice(0, 8000), agentSlug ?? null)
  } catch (e) { console.warn(`meetings: conversa ${tenant.slug}: ${e?.message ?? e}`) }
}
const heldByPerson = async (press, tenantId, cardId) => (await press.store.findConversation(tenantId, 'email', `card:${cardId}`))?.status === 'human'
const fetchFor = (press, tenant) => pluginFetch(press, tenant, 'meetings')

/**
 * "Do not write to me" is about the person, not about this card: the contact leaves the
 * list, so another list or chat does not write again. A person may restore it in Leads.
 * @returns {Promise<boolean>} false when the card has no lead to remove
 */
async function optOut(press, tenant, card, reason) {
  if (!card.lead_id) return false
  if (!await press.store.removeLead(tenant.id, card.lead_id, { by: 'agente SDR', reason })) return false
  // From here the removal is what blocks the card (getCard says so), and restoring the lead lifts it.
  const fresh = await press.store.getCard(tenant.id, card.id)
  if (fresh) await press.store.updateCard(tenant.id, card.id, { thread: fresh.thread })
  return true
}

/** Held cards follow the setup: released when it is complete, relabelled when another step is missing. */
export async function releaseHeld(press, tenant) {
  const s = settingsOf(press, tenant)
  for (const card of await press.store.listCards(tenant.id)) {
    // Leads that waited for a calendar may be old: a person releases each one. Connecting an account never mails a backlog.
    const hold = holdFor(press, tenant, s, card.thread) ?? (['approval', 'google', 'gmail'].includes(card.thread?.hold) ? 'approval' : null)
    if (!card.thread?.hold || card.thread.hold === hold || !['backlog', 'waiting'].includes(card.lane)) continue
    await press.store.updateCard(tenant.id, card.id, {
      nextRunAt: hold ? null : utcStamp(),
      report: hold ? HOLD_REPORT[hold] : 'Configuração completa. O agente vai escrever.',
      thread: { ...card.thread, hold, wake: 'first' },
    })
  }
}

export default definePressPlugin({
  id: 'meetings',
  name: 'Reuniões',
  description: 'Quando um lead chega, o agente do quadro escreve por Resend ou Gmail: entende a empresa, tira dúvidas e manda material. Só quem quer implementar recebe o link para marcar a conversa na agenda conectada no plugin Google Agenda (sem ela, por convite de e-mail).',
  version: '3.0.0',
  category: 'vendas',
  permissions: ['network:oauth2.googleapis.com', 'network:gmail.googleapis.com', 'network:www.googleapis.com', 'network:api.resend.com', 'network:brasilapi.com.br', 'network:minhareceita.org'],
  connection: {
    label: 'Gmail',
    provider: 'google',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    scopes: ['https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.readonly'],
    authorizeParams: { access_type: 'offline', prompt: 'consent' },
    setupUrl: 'https://console.cloud.google.com/apis/credentials',
    account: googleAccount,
  },
  settings: [
    { key: 'resend_api_key', label: 'Resend: API key', type: 'secret', help: 'Com ela, os e-mails saem pelo Resend e não pelo Gmail. Use uma chave Full access: a de Sending access não lê as respostas.' },
    { key: 'resend_from', label: 'Resend: remetente', type: 'string', help: 'Ex.: Ana <ana@suaempresa.com.br>. O domínio precisa estar verificado no Resend.' },
    { key: 'resend_reply_domain', label: 'Resend: domínio das respostas', type: 'string', help: 'Domínio com Receiving ligado no Resend: um subdomínio seu (respostas.suaempresa.com.br) ou o <id>.resend.app. Não use o domínio que já recebe os e-mails da empresa.' },
    { key: 'resend_forward_to', label: 'Resend: encaminhar para', type: 'string', help: 'Opcional. Recebe cópia das respostas dos leads e de tudo que chegar no endereço do remetente (se o domínio dele também recebe pelo Resend).' },
    { key: 'resend_webhook_secret', label: 'Resend: segredo do webhook', type: 'secret', help: 'O whsec_… do webhook PRESS_PUBLIC_URL/press/channels/resend/<cliente>, com os eventos email.received, email.bounced, email.complained e email.suppressed.' },
    { key: 'meeting_link', label: 'Link da chamada', type: 'string', help: 'Opcional. Vai no convite enviado por e-mail (sem agenda conectada).' },
    { key: 'timezone', label: 'Fuso', type: 'string', default: PRODUCT.timezone },
    { key: 'work_start', label: 'Início do expediente (hora)', type: 'number', default: 9 },
    { key: 'work_end', label: 'Fim do expediente (hora)', type: 'number', default: 18 },
    { key: 'slot_minutes', label: 'Duração da conversa (minutos)', type: 'number', default: 30 },
    { key: 'agent_slug', label: 'Agente do quadro', type: 'string', default: 'agenda' },
    { key: 'max_attempts', label: 'E-mails seguidos sem resposta', type: 'number', default: 3 },
    { key: 'retry_hours', label: 'Horas até o primeiro lembrete', type: 'number', default: 24, help: 'O intervalo cresce a cada lembrete: 24, 48, 72 horas.' },
    { key: 'min_score', label: 'Score mínimo para a agenda (0 a 100)', type: 'number', default: 75, help: 'O score soma o que se sabe do lead: empresa, nicho, problema, cargo, canal, volume, prazo e sistemas.' },
    { key: 'min_confidence', label: 'Confiança mínima para a agenda (0 a 100)', type: 'number', default: 80, help: 'CNPJ ativo na Receita 40, domínio do e-mail igual ao nome da empresa 25 (obrigatório), nome confere 15, e-mail corporativo 10, respondeu 10.' },
    { key: 'min_capital', label: 'Capital social mínimo de uma empresa grande (R$)', type: 'number', default: 1_000_000, help: 'Grande é: CNPJ ativo, porte "Demais", fora do Simples e com este capital. As outras são atendidas só por e-mail.' },
    { key: 'first_delay_minutes', label: 'Espera antes do primeiro e-mail (minutos)', type: 'number', default: 15, help: 'Para quem veio do chat terminar a conversa no site antes.' },
    { key: 'pilot_offer', label: 'Condições do piloto por e-mail', type: 'text', help: 'O que o agente pode oferecer sozinho às empresas menores: o que inclui, valor, prazo e como contratar. Vazio: ele fecha o escopo, não fala de valor e avisa você para responder na conversa.' },
    { key: 'materials', label: 'Materiais de apoio', type: 'json', default: [], help: 'Lista de {"id","title","description","when","url"}. O agente escolhe um por e-mail. "when" diz ao agente quando usar.' },
  ],
  tools: [
    {
      name: 'meetings_thread',
      description: 'Tudo o que se sabe do lead deste card: e-mails trocados, conversa no site, perfil, score, o que falta saber, materiais disponíveis e o caminho (route). Chame primeiro.',
      parameters: {},
      async execute(_args, toolCtx) {
        const ctx = { ...toolCtx, settings: withResendEnv(toolCtx.tenant.slug, toolCtx.settings) }
        const found = await taskCard(deps.press.store, ctx)
        if (found.error) return found
        const card = found.card
        let talk
        try { talk = await conversationOf(deps.press, ctx, card) } catch (e) { return { error: `não li o fio: ${e.message}` } }
        if (talk.messages.length) {
          const last = talk.inbound.at(-1)
          // Resend replies are already on the timeline, whole.
          await deps.press.store.addCardEvent(ctx.tenant.id, card.id, 'thread', { count: talk.messages.length, ...(last && card.thread?.gmailThreadId ? { from: last.from, text: ownWords(last.text).slice(0, 800) } : {}) })
        }
        return {
          email: card.thread?.email ?? null, noEmail: !!card.thread?.noEmail,
          askedForContact: !card.thread?.cold,
          ...(card.thread?.prospect ? { whyWeWrite: card.thread.prospect } : {}),
          unansweredEmails: card.emails_sent, maxUnanswered: card.max_attempts,
          ...standing(card, ctx.settings),
          materials: materialsOf(ctx.settings, deps.press.publicUrl).filter(m => !(card.thread?.materials ?? []).includes(m.id)).map(({ id, title, when }) => ({ id, title, when })),
          chat: talk.chat, messages: talk.messages,
        }
      },
    },
    {
      name: 'meetings_profile',
      description: 'Grava o que o lead contou (só o que ele disse, nunca suposição) e o interesse dele. Confere o CNPJ na Receita. Devolve o score, o que falta e o caminho. Chame antes de escrever.',
      parameters: {
        ...Object.fromEntries(Object.entries(PROFILE).map(([k, f]) => [k, { type: 'string', description: f.label }])),
        intent: { type: 'string', description: Object.entries(INTENTS).map(([k, v]) => `${k}: ${v}`).join('; ') },
        intent_quote: { type: 'string', description: 'obrigatório com implement: a frase exata, escrita pelo lead em uma resposta de e-mail, dizendo que quer implementar, contratar ou começar. Uma dúvida ou um "faz sentido" não bastam' },
      },
      async execute(args, toolCtx) {
        const ctx = { ...toolCtx, settings: withResendEnv(toolCtx.tenant.slug, toolCtx.settings) }
        const found = await taskCard(deps.press.store, ctx)
        if (found.error) return found
        const card = found.card
        let note
        let said
        const spoken = async () => (said ??= (await conversationOf(deps.press, ctx, card)).said)
        const facts = { ...args }
        let company
        if (cleanCnpj(args.cnpj) && cleanCnpj(args.cnpj) !== card.thread?.company?.cnpj) {
          const cnpj = cleanCnpj(args.cnpj)
          delete facts.cnpj
          try {
            if (!validCnpj(cnpj)) note = 'o CNPJ não é válido: peça de novo, com os 14 dígitos'
            else if (!cnpjWritten(cnpj, await spoken())) note = 'este CNPJ não está em nenhuma resposta do lead: não use'
            else {
              company = await lookupCnpj(pull(ctx), cnpj)
              if (!company) note = 'a Receita não conhece este CNPJ: peça para conferir'
              else if (!company.active) note = `este CNPJ consta como ${company.status.toLowerCase()} na Receita: pergunte se há outro`
              if (company) facts.cnpj = cnpj
            }
          } catch (e) { note = `${e.message}: siga a conversa, o CNPJ será conferido depois` }
        } else delete facts.cnpj
        const thread = { ...card.thread, profile: mergeProfile(card.thread?.profile, facts), ...(company ? { company } : {}) }
        if (args.intent !== undefined && args.intent !== '') {
          if (!Object.hasOwn(INTENTS, args.intent)) return { error: `intent inválido: use ${Object.keys(INTENTS).join(', ')}` }
          if (args.intent === 'implement') {
            try { await spoken() } catch (e) { return { error: `não li o fio: ${e.message}` } }
            if (saidByLead(args.intent_quote, said)) Object.assign(thread, { intent: 'implement', intentQuote: String(args.intent_quote).trim().slice(0, 300) })
            else note = [note, 'intent_quote não é uma frase que o lead escreveu em resposta a um e-mail: o interesse não mudou. Use interested, resolva a dúvida dele e pergunte se quer implementar.'].filter(Boolean).join('. ')
          } else Object.assign(thread, { intent: args.intent, intentQuote: null })
          // Final on this card too: a card without a lead has only this.
          if (args.intent === 'no') thread.blocked = OPTED_OUT
        }
        thread.score = scoreOf(thread.profile)
        thread.route = routeOf(thread, limitsOf(ctx.settings))
        const updated = await deps.press.store.updateCard(ctx.tenant.id, card.id, { thread })
        if (args.intent === 'no') await optOut(deps.press, ctx.tenant, card, 'Pediu para não receber contato')
        const known = Object.keys(thread.profile).filter(k => thread.profile[k] !== card.thread?.profile?.[k])
        if (known.length || thread.intent !== card.thread?.intent) {
          await deps.press.store.addCardEvent(ctx.tenant.id, card.id, 'profile', { score: thread.score, confidence: thread.route.confidence, size: thread.route.size, company: company ? `${company.name} · ${company.status} · ${company.size}` : undefined, intent: INTENTS[thread.intent] ?? null, learned: known.map(k => `${PROFILE[k].label}: ${thread.profile[k]}`), quote: thread.intent === 'implement' ? thread.intentQuote : undefined })
        }
        return { ok: true, ...(note ? { note } : {}), ...standing(updated, ctx.settings) }
      },
    },
    {
      name: 'meetings_send',
      description: 'Envia UM e-mail ao lead deste card. O destinatário, a assinatura, o material e o link da agenda são postos pelo sistema: não escreva endereços nem horários. Quando route é call, o botão para o lead marcar a conversa vai junto: escreva o texto convidando para a conversa de 30 minutos. Nos outros casos, não fale em reunião.',
      parameters: {
        intro: { type: 'string', description: 'o corpo do e-mail, até 120 palavras, parágrafos curtos, sem assinatura' },
        subject: { type: 'string', description: 'assunto curto (só vale no primeiro e-mail)' },
        material: { type: 'string', description: 'id de um material da lista, opcional' },
        invite_call: { type: 'boolean', description: 'deixe vazio. Use false só quando o lead tem uma dúvida que precisa ser resolvida antes da conversa' },
      },
      required: ['intro'],
      async execute(args, toolCtx) {
        const ctx = { ...toolCtx, settings: withResendEnv(toolCtx.tenant.slug, toolCtx.settings) }
        const found = await taskCard(deps.press.store, ctx)
        if (found.error) return found
        const card = found.card
        const s = ctx.settings
        const gate = canSend(card)
        if (gate.error) return gate
        const intro = String(args.intro ?? '').trim()
        if (!intro) return { error: 'escreva o corpo do e-mail em intro' }
        if (/https?:\/\/|www\./i.test(intro)) return { error: 'tire os links do texto: use material ou invite_call' }
        if (await heldByPerson(deps.press, ctx.tenant.id, card.id)) return { error: 'uma pessoa assumiu este e-mail: não escreva. Só kanban_report.' }
        const { route, why } = routeOf(card.thread, limitsOf(s))
        // Someone who may have the call gets the link without depending on the model remembering it.
        // Prices and discounts come from the settings or from a person, never from the model.
        if (/(?:R\$|US\$|€)\s*\d|\d[\d.,]*\s*(?:reais|mil reais|%\s*(?:de\s+)?desconto)|desconto de \d/i.test(intro)) return { error: 'tire valores e descontos do texto: quem define preço é a equipe' }
        const invite = route === 'call' && args.invite_call !== false && args.invite_call !== 'false'
        if (!invite && (args.invite_call === true || args.invite_call === 'true')) return { error: `a agenda não é para este lead agora: ${why.join('; ') || 'empresa menor, atendida por e-mail'}` }
        if (invite && !bookingOf(deps.press, ctx.tenant, s)) return { error: 'nenhuma agenda conectada neste cliente' }
        const sentBefore = card.thread.materials ?? []
        const material = args.material ? materialsOf(s, deps.press.publicUrl).find(m => m.id === args.material) : undefined
        if (args.material && !material) return { error: 'material inexistente: use um id da lista de meetings_thread' }
        if (material && sentBefore.includes(material.id)) return { error: 'este material já foi enviado a este lead: escolha outro ou nenhum' }
        const viaResend = mailerFor(card, s) === 'resend'
        const missing = viaResend ? resendMissing(s) : []
        if (missing.length) return { error: `Resend incompleto neste cliente: falta ${missing.join(', ')}` }
        const auth = viaResend ? {} : await gmailToken(ctx.accessToken)
        if (auth.error) return auth
        // Through Resend the subject is what keeps the conversation together in the lead's mailbox.
        const subject = (viaResend || card.thread.prospect) && card.thread.subject
          ? `Re: ${card.thread.subject}`
          : String(args.subject || ctx.t('Sobre o seu contato com {name}', { name: ctx.tenant.name })).replace(/\s+/g, ' ').trim().slice(0, 120)
        const { text, html } = render(ctx, invite ? 'booking' : templateFor(card), {
          intro, subject, material,
          ...(route === 'quote' && String(s.pilot_offer ?? '').trim() ? { details: String(s.pilot_offer).trim().slice(0, 4000) } : {}),
          ...(card.thread.cold ? { heading: ctx.t('Uma ideia para a sua empresa'), footer: card.thread.prospect ? ctx.t('Encontramos este contato no site público {site}. Para não receber mais nada de {empresa}, responda “parar” e o contato sai da nossa lista.', { site: card.thread.prospect.site, empresa: '{empresa}' }) : ctx.t('Você recebeu este e-mail do time de {empresa}. Se não quiser mais contato, responda avisando.') } : {}), ...(invite ? { cta: { label: ctx.t('Escolher horário'), url: bookingUrl(deps.press.publicUrl, ctx.tenant, card) } } : {}),
        })
        try {
          const sent = viaResend
            ? await sendResend(pull(ctx), s, { card, subject, text, html, inReplyTo: card.thread.lastMessageId })
            : await sendGmail(pull(ctx), auth.token, { raw: rfc822({ from: s.oauth_account || 'me', to: card.thread.email, subject, text, html }), threadId: card.thread.gmailThreadId })
          const emailsSent = Number(card.emails_sent ?? 0) + 1
          const total = Number(card.thread.totalEmails ?? card.emails_sent ?? 0) + 1
          await deps.press.store.updateCard(ctx.tenant.id, card.id, {
            emailsSent, lane: 'waiting', lockedUntil: null,
            // Each reminder waits longer than the one before.
            nextRunAt: utcStamp(Date.now() + (card.retry_minutes || 1440) * emailsSent * 60_000),
            report: invite ? 'Link da agenda enviado: o lead escolhe o horário.' : `E-mail ${total} enviado${material ? ` com “${material.title}”` : ''}.`,
            thread: {
              ...card.thread, wake: 'silence', errorStreak: 0, totalEmails: total,
              ...(material ? { materials: [...sentBefore, material.id] } : {}), ...(invite ? { invited: true } : {}), ...(route === 'quote' ? { quote: true } : {}),
              ...(viaResend || card.thread.prospect ? { subject: card.thread.subject || subject } : {}), ...(viaResend ? {} : { gmailThreadId: sent.threadId || card.thread.gmailThreadId }),
            },
          })
          await deps.press.store.addCardEvent(ctx.tenant.id, card.id, 'email', { id: sent.id, n: total, to: card.thread.email, subject, text: text.slice(0, 3000), material: material?.title, invite: invite || undefined })
          await mirror(deps.press, ctx.tenant, card, 'assistant', text, ctx.agentSlug)
          // No conditions on file: the price is a person's, and they answer inside this same thread.
          if (route === 'quote' && !card.thread.quote && !String(s.pilot_offer ?? '').trim() && s.resend_forward_to && viaResend) {
            await sendBrief(pull(ctx), s, {
              card, key: 'quote', subject: `Cotação de piloto: ${card.thread.profile?.company ?? card.title}`,
              mail: render(ctx, 'owner', { heading: ctx.t('Lead pronto para a cotação'), details: profileText(card.thread), closing: ctx.t('Responda em Conversas, filtro E-mail: a mensagem sai no mesmo fio.') }),
            }).catch(e => console.warn(`meetings: quote ${ctx.tenant.slug}: ${e?.message ?? e}`))
          }
          return { ok: true, sent: total, next: 'E-mail enviado. Agora só kanban_report.' }
        } catch (e) { return { error: `e-mail não saiu: ${e.message}` } }
      },
    },
  ],
  setup(ctx) {
    deps.press = ctx.press
    deps.logger = ctx.logger
    ctx.effect(() => ctx.press.registry.onCard('meetings', {
      // A person released this lead.
      runNow: card => (card.thread?.hold === 'approval' ? { ...card.thread, hold: null, wake: 'first' } : undefined),
      // A lead is done when the conversation is booked. Before that, a closed card would not wake on the reply.
      refuseMove: ({ thread }, lane) => (lane === 'done' && thread?.email && !thread.booked && !thread.quote ? 'este lead só vai para done quando marcar a conversa ou aceitar o piloto: deixe como está ou use waiting' : undefined),
      // A person vouches for this lead: the calendar opens once the lead says yes.
      actions: { allow_call: (card, user) => ({ ...card.thread, callApproved: user.email }) },
    }))
    ctx.press.ownerMail = (tenant, fetch, message) => ownerMail(ctx.press, tenant, fetch, message)
    ctx.effect(() => ctx.press.registry.onLead(lead => handleLead(ctx.press, lead), { needs: ['kanban', 'meetings'] }))
    if (ctx.press.registerChannel) {
      ctx.effect(() => ctx.press.registerChannel('email', {
        sendHuman: args => sendHuman(ctx.press, args),
        onStatus: args => handOver(ctx.press, args),
      }))
    }
    const webhooks = new RateLimiter({ limit: WEBHOOKS_PER_MINUTE })
    const visits = new RateLimiter({ limit: VISITS_PER_MINUTE })
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix', path: '/press/agendar', handler: (req, res) => bookingPage(ctx, visits, req, res),
    }))
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix', path: '/press/channels/resend', handler: (req, res) => resendWebhook(ctx, webhooks, req, res),
    }))
    if (ctx.press.registerJob) ctx.effect(() => ctx.press.registerJob('meetings', () => poll(ctx)))
    // With an external clock (Vercel Cron) there is no timer: a suspended instance would claim work and freeze on it.
    if (process.env.CRON_SECRET || process.env.PRESS_CRON_SECRET) return
    const timer = setInterval(() => { void poll(ctx).catch(e => ctx.logger?.warn?.('meetings: %s', e?.message ?? e)) }, 60_000)
    if (timer.unref) timer.unref()
    ctx.effect(() => () => clearInterval(timer))
  },
})

/**
 * `ctx.press.ownerMail`: another plugin's notice to the people of this client, in its
 * theme. Its sender and key stay here. `fetch` is the caller's egress-checked fetch.
 * @param {{ to?: string, key: string, subject: string, heading: string, details: string, closing?: string }} message  the same `key` is mailed once
 */
async function ownerMail(press, tenant, fetch, { to, key, ...data }) {
  const s = settingsOf(press, tenant)
  const address = String(to || s.resend_forward_to || '').trim()
  if (!press.registry.isEnabled(tenant, 'meetings') || !s.resend_api_key || !s.resend_from || !address) throw new Error('para enviar avisos, ligue o plugin Reuniões, preencha a chave e o remetente do Resend e diga o e-mail de destino')
  await sendBrief(fetch, { ...s, resend_forward_to: address }, {
    card: { id: createHash('sha256').update(`${tenant.id}:${key}`).digest('hex').slice(0, 32) }, key: 'notice', subject: data.subject,
    mail: renderEmail({ spec: tenant.published ?? tenant.draft, slug: tenant.slug, publicUrl: press.publicUrl }, 'owner', data),
  })
}

/** Public page where an invited lead picks the time. See agenda.js. */
async function bookingPage(ctx, visits, req, res) {
  const { press } = ctx
  await press.store.fresh?.()
  const at = readPath(req.url)
  const tenant = at && press.store.getTenantBySlug(at.slug)
  const spec = tenant?.published ?? tenant?.draft
  const s = tenant ? settingsOf(press, tenant) : {}
  const show = (code, data) => {
    res.writeHead(code, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    })
    res.end(agendaPage({ spec, settings: s, ...data }))
  }
  const t = translator(spec?.language)
  const gone = () => show(404, { title: t('Link indisponível'), text: t('Responda ao nosso e-mail e combinamos por lá.') })
  if (!tenant || tenant.status !== 'active' || !press.registry.isEnabled(tenant, 'meetings')) return gone()
  if (!['GET', 'HEAD', 'POST'].includes(req.method)) { res.writeHead(405); return res.end() }
  if (!visits.hit(at.cardId).ok) return show(429, { title: t('Muitas tentativas'), text: t('Espere um minuto e abra o link de novo.') })
  const card = await press.store.getCard(tenant.id, at.cardId)
  if (card?.thread?.booked) return show(200, { booked: card.thread.booked })
  if (!card?.thread?.invited || card.thread.blocked || !card.thread.email) return gone()
  const fetchFn = fetchFor(press, tenant)
  try {
    if (req.method !== 'POST') return show(200, { slots: await openSlots(press, tenant, s, fetchFn) })
    let raw = ''
    for await (const c of req) { raw += c; if (raw.length > 2000) { res.writeHead(413, { connection: 'close' }); return res.end() } }
    const out = await bookSlot(press, { tenant, spec, settings: s, card, slotId: new URLSearchParams(raw).get('slot'), fetchFn })
    return out.booked ? show(200, { booked: out.booked }) : show(409, { slots: out.slots, notice: t('Esse horário acabou de ser ocupado. Escolha outro.') })
  } catch (e) {
    ctx.logger?.warn?.('meetings: agenda %s: %s', tenant.slug, e?.message ?? e)
    return show(503, { title: t('Agenda fora do ar'), text: t('Tente de novo em alguns minutos ou responda ao nosso e-mail.') })
  }
}

const cardOfConversation = async (press, tenant, conversation) => {
  const id = String(conversation.external_id ?? '').replace(/^card:/, '')
  const card = await press.store.getCard(tenant.id, id)
  if (!card) throw new Error('o card deste e-mail não existe mais')
  return card
}

/** A person answers inside the lead's e-mail thread, signed by them. The agent stays out until given back. */
export async function sendHuman(press, { tenant, conversation, text, user, fetchFn = fetchFor(press, tenant) }) {
  const s = settingsOf(press, tenant)
  const card = await cardOfConversation(press, tenant, conversation)
  if (card.thread?.blocked) throw new Error(card.thread.blocked)
  if (conversation.status !== 'human') {
    await press.store.setConversation(tenant.id, conversation.id, { status: 'human' })
    await handOver(press, { tenant, conversation, status: 'human', user })
  }
  const spec = tenant.published ?? tenant.draft
  const t = translator(spec?.language)
  const subject = card.thread.subject ? `Re: ${card.thread.subject}` : t('Sobre o seu contato com {name}', { name: tenant.name })
  const mail = renderEmail({ spec, slug: tenant.slug, publicUrl: press.publicUrl }, 'reply', { intro: text, subject, heading: t('Sobre o seu piloto'), signature: [user?.name, spec?.theme?.title || tenant.name].filter(Boolean).join(' · ') })
  const viaResend = mailerFor(card, s) === 'resend'
  if (viaResend && resendMissing(s).length) throw new Error('Resend incompleto neste cliente')
  const sent = viaResend
    ? await sendResend(fetchFn, s, { card, subject, ...mail, inReplyTo: card.thread.lastMessageId })
    : await sendGmail(fetchFn, await connectionToken(press.registry, tenant, 'meetings'), { raw: rfc822({ from: s.oauth_account || 'me', to: card.thread.email, subject, ...mail }), threadId: card.thread.gmailThreadId })
  const total = Number(card.thread.totalEmails ?? card.emails_sent ?? 0) + 1
  const fresh = await press.store.getCard(tenant.id, card.id) ?? card
  await press.store.updateCard(tenant.id, card.id, {
    thread: { ...fresh.thread, totalEmails: total, ...(viaResend ? { subject: fresh.thread.subject || subject } : { gmailThreadId: sent.threadId || fresh.thread.gmailThreadId }) },
    report: `${user?.name || 'Uma pessoa'} respondeu por e-mail.`,
  })
  await press.store.addCardEvent(tenant.id, card.id, 'email', { id: sent.id, n: total, to: card.thread.email, subject, text: mail.text.slice(0, 3000), by: user?.name || user?.email || 'atendente' })
}

/** Somebody took the thread, gave it back, or closed it in Conversas. */
export async function handOver(press, { tenant, conversation, status, user }) {
  const card = await cardOfConversation(press, tenant, conversation).catch(() => undefined)
  if (!card) return
  const who = user?.name || user?.email || 'Uma pessoa'
  const patch = {
    human: { lane: 'waiting', nextRunAt: null, report: `${who} assumiu o e-mail. O agente está parado.` },
    bot: card.thread?.booked || card.thread?.blocked ? null : { lane: 'waiting', nextRunAt: utcStamp(), emailsSent: 0, report: 'Devolvido ao agente.', thread: { ...card.thread, wake: 'reply' } },
    closed: { lane: 'done', nextRunAt: null, report: `${who} encerrou a conversa.` },
  }[status]
  // A running turn keeps its lane: meetings_send and the worker look at the conversation, not at the card.
  if (patch) await press.store.updateCard(tenant.id, card.id, card.lane === 'doing' ? { report: patch.report } : { ...patch, lockedUntil: null })
  await press.store.addCardEvent(tenant.id, card.id, 'handover', { to: status, by: who })
}

const openSlots = async (press, tenant, settings, fetchFn) => freeSlots({
  language: matchLocale((tenant.published ?? tenant.draft)?.language),
  settings,
  // Both: an event just created may take a moment to show as busy.
  busy: async range => [...await bookedTimes(press, tenant.id), ...(bookingOf(press, tenant, settings) === 'calendar' ? await press.calendar.busy(tenant, fetchFn, range) : [])],
})

/** Book the time the lead clicked, if it is still free right now. */
export async function bookSlot(press, { tenant, spec, settings: s, card, slotId, fetchFn }) {
  const slots = await openSlots(press, tenant, s, fetchFn)
  const slot = slots.find(x => x.id === slotId)
  if (!slot) return { slots }
  const mode = bookingOf(press, tenant, s)
  if (!mode) throw new Error('nenhuma agenda conectada')
  const t = translator(spec?.language)
  const renderFor = (template, data) => renderEmail({ spec, slug: tenant.slug, publicUrl: press.publicUrl }, template, data)
  const who = card.thread.profile?.company || card.thread.profile?.name || ''
  const summary = `${who ? `${who} e ` : 'Conversa com '}${tenant.name}`
  let link = s.meeting_link || null
  if (mode === 'calendar') {
    const event = await press.calendar.book(tenant, fetchFn, {
      id: eventIdOf(card), summary, start: slot.start, end: slot.end, timeZone: s.timezone || PRODUCT.timezone, attendees: [card.thread.email], location: link || undefined, meet: !link,
    })
    link ??= event.hangoutLink ?? null
  } else {
    await sendInvite(fetchFn, s, { card, slot, to: card.thread.email, who: 'lead', summary, mail: renderFor('invite', { when: slot.label, link }) })
  }
  const booked = { start: slot.start, end: slot.end, link }
  // Read again: the agent may have written to the card meanwhile.
  const fresh = await press.store.getCard(tenant.id, card.id) ?? card
  await press.store.updateCard(tenant.id, card.id, { lane: 'done', nextRunAt: null, lockedUntil: null, report: `Conversa marcada pelo lead: ${slot.label}.`, thread: { ...fresh.thread, booked, wake: null } })
  await press.store.addCardEvent(tenant.id, card.id, 'booked', { slot: slot.id, when: slot.label, link: link ?? undefined })
  if (s.resend_forward_to && mailerOf(s) === 'resend') {
    const about = { when: slot.label, link, details: profileText(fresh.thread) }
    // The meeting is booked: a failed notice must not tell the lead otherwise.
    await (mode === 'invite'
      ? sendInvite(fetchFn, s, { card, slot, to: s.resend_forward_to, who: 'owner', summary, mail: renderFor('owner', about) })
      : sendBrief(fetchFn, s, { card, subject: `Nova conversa: ${summary} (${slot.label})`, mail: renderFor('owner', { ...about, closing: t('O evento já está na sua agenda.') }) })
    ).catch(e => console.warn(`meetings: owner ${tenant.slug}: ${e?.message ?? e}`))
  }
  return { booked }
}

/**
 * Resend → card. Only signed posts count. A card whose agent is working answers
 * 503: Resend delivers again, and the turn's own writes are not overwritten.
 */
async function resendWebhook(ctx, limiter, req, res) {
  const { store, registry } = ctx.press
  // The rest of an oversized body is never read: keep-alive would hang on it.
  const end = code => { res.writeHead(code, code === 413 ? { connection: 'close' } : {}); res.end() }
  await store.fresh?.()
  const slug = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean)[3]
  const tenant = slug && store.getTenantBySlug(slug)
  if (!tenant || !registry.isEnabled(tenant, 'meetings')) return end(404)
  const s = settingsOf(ctx.press, tenant)
  if (!s.resend_api_key || !s.resend_webhook_secret) return end(404)
  if (req.method !== 'POST') return end(405)
  if (!limiter.hit(tenant.id).ok) return end(429)
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > MAX_BODY) return end(413)
    chunks.push(c)
  }
  const raw = Buffer.concat(chunks)
  if (!verifyWebhook(s.resend_webhook_secret, req.headers, raw)) return end(401)
  let event
  try { event = JSON.parse(raw.toString('utf8')) } catch { return end(400) }
  try { end(await handleResendEvent(ctx.press, { tenant, settings: s, event, deliveryId: String(req.headers['svix-id']) })) } catch (e) {
    ctx.logger?.warn?.('meetings: resend %s: %s', tenant.slug, e?.message ?? e)
    end(502)
  }
}

/** @returns {Promise<number>} the HTTP status; 5xx asks Resend to deliver again */
export async function handleResendEvent(press, { tenant, settings, event, deliveryId, fetchFn = fetchFor(press, tenant) }) {
  const { store } = press
  const data = event?.data ?? {}
  const received = event?.type === 'email.received'
  const dead = received ? undefined : deadAddress(event ?? {})
  if (!received && !dead) return 200
  const cardId = received ? cardIdFrom(data, settings) : data.tags?.card
  let card = cardId && typeof cardId === 'string' ? await store.getCard(tenant.id, cardId) : undefined
  const direct = received && !card && !!settings.resend_forward_to && toSender(data, settings)
  if (!card && !direct) return 200
  const mail = received ? await receivedEmail(fetchFn, settings, data.email_id) : null
  if (direct) {
    await forwardEmail(fetchFn, settings, data.email_id, mail)
    return 200
  }
  // The person's copy of a lead's reply is a courtesy: if it fails, the agent still reads the reply.
  if (mail) await forwardEmail(fetchFn, settings, data.email_id, mail).catch(e => console.warn(`meetings: forward ${tenant.slug}: ${e?.message ?? e}`))
  // Read again: fetching the body took time, and an agent may have started.
  if (mail) card = await store.getCard(tenant.id, cardId)
  if (!card || (card.thread?.wokeIds ?? []).includes(deliveryId)) return 200
  if (card.lane === 'doing') return 503
  const thread = { ...card.thread, wokeIds: [...(card.thread?.wokeIds ?? []), deliveryId].slice(-40) }
  const open = card.lane === 'waiting'
  if (dead) {
    await store.updateCard(tenant.id, card.id, {
      thread: { ...thread, blocked: dead }, ...(card.lane === 'done' ? {} : { lane: 'failed', nextRunAt: null, report: dead }),
    })
    await store.addCardEvent(tenant.id, card.id, 'undeliverable', { reason: dead })
    // A spam complaint is a request to stop. A bounce is only a bad address.
    if (event.type === 'email.complained') await optOut(press, tenant, card, 'Marcou o e-mail como spam')
    return 200
  }
  if (mail.messageId) thread.lastMessageId = mail.messageId
  const held = await heldByPerson(press, tenant.id, card.id)
  // "Parar" needs no model, on any road the reply came by. Only from the person we wrote to.
  const stop = !mail.auto && asksToStop(ownWords(mail.text)) && (/<([^>]+)>/.exec(mail.from)?.[1] ?? mail.from).toLowerCase() === String(thread.email ?? '').toLowerCase()
  const wake = open && !mail.auto && !held && !stop
  // Only the mailbox we wrote to, or one whose domain really sent it: the From line alone is free text.
  const from = /<([^>]+)>/.exec(mail.from)?.[1] ?? mail.from
  if (!mail.auto && (from.toLowerCase() === String(thread.email ?? '').toLowerCase() || mail.authentic)) thread.senders = [...new Set([...(thread.senders ?? []), from.toLowerCase()])].slice(-5)
  if (wake) thread.wake = 'reply'
  // The event first: a woken agent reads the reply from it.
  await store.addCardEvent(tenant.id, card.id, 'inbound', { id: data.email_id, count: 1, from: mail.from, text: mail.text, auto: mail.auto || undefined, woke: wake, held: held || undefined })
  await mirror(press, tenant, card, 'user', ownWords(mail.text) || mail.text)
  if (stop) {
    await store.updateCard(tenant.id, card.id, { lane: 'failed', nextRunAt: null, report: OPTED_OUT, thread: { ...thread, blocked: OPTED_OUT } })
    await optOut(press, tenant, card, 'Pediu para não receber contato')
    return 200
  }
  await store.updateCard(tenant.id, card.id, {
    thread,
    // A reply starts a new count of unanswered e-mails.
    ...(wake ? { nextRunAt: utcStamp(), emailsSent: 0 } : {}),
    // A closed card is a person's decision to reopen: the lead may have asked to stop.
    ...(['done', 'failed'].includes(card.lane) && !mail.auto ? { report: `O lead respondeu depois do encerramento: leia o card. Antes: ${card.report ?? ''}`.slice(0, 500) } : {}),
  })
  return 200
}

async function poll(ctx) {
  for (const tenant of ctx.press.store.listTenants()) {
    if (!ctx.press.registry.isEnabled(tenant, 'meetings')) continue
    const s = settingsOf(ctx.press, tenant)
    await releaseHeld(ctx.press, tenant)
    if (!s.oauth_refresh_token) continue
    const waiting = (await ctx.press.store.listCards(tenant.id)).filter(c => c.lane === 'waiting' && c.thread?.gmailThreadId).slice(0, 20)
    if (!waiting.length) continue
    const auth = await gmailToken(() => connectionToken(ctx.press.registry, tenant, 'meetings'))
    if (auth.error) continue
    for (const card of waiting) {
      try {
        const thread = await googleJson(fetchFor(ctx.press, tenant), auth.token, `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(card.thread.gmailThreadId)}?format=full`)
        const fresh = inboundIds(threadMessages(thread), card.thread.wokeIds, s.oauth_account)
        if (!fresh.length) continue
        const wokeIds = [...(card.thread.wokeIds ?? []), ...fresh.map(m => m.id)].slice(-40)
        const bounce = fresh.find(m => /mailer-daemon|postmaster@/i.test(m.from))
        const stop = fresh.find(m => !m.auto && asksToStop(ownWords(m.text)))
        // Neither needs a model: a wrong address, and a person who said no.
        if (bounce || stop) {
          const why = stop ? OPTED_OUT : 'O e-mail voltou: endereço inválido.'
          await ctx.press.store.updateCard(tenant.id, card.id, { lane: 'failed', nextRunAt: null, report: why, thread: { ...card.thread, wokeIds, blocked: why } })
          await ctx.press.store.addCardEvent(tenant.id, card.id, stop ? 'inbound' : 'undeliverable', stop ? { count: 1, from: stop.from, text: ownWords(stop.text).slice(0, 800), woke: false } : { reason: why })
          if (stop) await optOut(ctx.press, tenant, card, 'Pediu para não receber contato')
          continue
        }
        if (fresh.every(m => m.auto)) {
          await ctx.press.store.updateCard(tenant.id, card.id, { thread: { ...card.thread, wokeIds } })
          await ctx.press.store.addCardEvent(tenant.id, card.id, 'inbound', { count: fresh.length, from: fresh[0].from, auto: true })
          continue
        }
        const held = await heldByPerson(ctx.press, tenant.id, card.id)
        for (const m of fresh) await mirror(ctx.press, tenant, card, 'user', ownWords(m.text) || m.text)
        const senders = [...new Set([...(card.thread.senders ?? []), ...fresh.map(m => (/<([^>]+)>/.exec(m.from)?.[1] ?? m.from).toLowerCase()).filter(a => a === String(card.thread.email).toLowerCase())])]
        await ctx.press.store.updateCard(tenant.id, card.id, {
          ...(held ? {} : { nextRunAt: utcStamp(), emailsSent: 0 }),
          thread: { ...card.thread, senders, wake: 'reply', wokeIds },
        })
        await ctx.press.store.addCardEvent(tenant.id, card.id, 'inbound', { count: fresh.length, from: fresh[0]?.from ?? undefined })
      } catch (e) {
        ctx.logger?.warn?.('meetings: poll %s: %s', tenant.slug, e?.message ?? e)
      }
    }
  }
}
