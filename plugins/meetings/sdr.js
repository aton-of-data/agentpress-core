/**
 * What the SDR knows about a lead, and which way the conversation goes.
 *
 * The model fills the profile; the numbers and the gates are code. A call costs a
 * person 30 minutes, so the booking link is only for a large company, checked in
 * the registry, whose own mailbox answered and said it wants to implement. Every
 * other company is served by e-mail, start to end.
 * @module
 */

import { confidenceOf, isLarge } from './company.js'

/** Weights add up to 100: the score is how much is known, weighted by how much it helps the call. */
export const PROFILE = Object.freeze({
  name: { label: 'Nome', weight: 5 },
  company: { label: 'Empresa', weight: 15 },
  niche: { label: 'Nicho', weight: 10 },
  problem: { label: 'Problema a resolver', weight: 15 },
  channel: { label: 'Canal de atendimento', weight: 10 },
  volume: { label: 'Volume de atendimento', weight: 10 },
  cnpj: { label: 'CNPJ', weight: 10 },
  role: { label: 'Cargo', weight: 10 },
  timeline: { label: 'Prazo para começar', weight: 10 },
  systems: { label: 'Sistemas que usa', weight: 5 },
})
export const REQUIRED = Object.freeze(['name', 'company', 'niche', 'problem'])
export const INTENTS = Object.freeze({
  unknown: 'ainda não sabemos', exploring: 'pesquisando', interested: 'achou interessante',
  implement: 'quer implementar', not_now: 'não é o momento', no: 'não quer contato',
})

const EMPTY = /^(?:-+|\?+|n\/?a|null|undefined|unknown|desconhecid[oa]|n[aã]o (?:informad[oa]|informou|sei|sabe|se aplica|disse))\.?$/i

/** Known facts plus the new ones. A blank or "não informado" never erases or scores. */
export function mergeProfile(current, patch) {
  const out = { ...current }
  for (const key of Object.keys(PROFILE)) {
    const v = String(patch?.[key] ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 200)
    if (v && !EMPTY.test(v) && !/n[aã]o (?:informad|informou|disse|mencion|especific)/i.test(v)) out[key] = v
  }
  return out
}

export const scoreOf = profile => Object.entries(PROFILE).reduce((sum, [k, f]) => sum + (profile?.[k] ? f.weight : 0), 0)
/** @returns {'alta' | 'média' | 'baixa'} */
export const priorityOf = score => (score >= 70 ? 'alta' : score >= 40 ? 'média' : 'baixa')
/** Fields still unknown: the ones a call needs first, then by weight. */
export const missingOf = profile => Object.keys(PROFILE).filter(k => !profile?.[k]).sort((a, b) => REQUIRED.includes(b) - REQUIRED.includes(a) || PROFILE[b].weight - PROFILE[a].weight)

/** Only what the person typed: without the quoted history, which holds our own words. */
export function ownWords(text) {
  const out = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (/^\s*>/.test(line)) continue
    if (/^\s*(?:(?:em|on)\s.{5,200}(?:escreveu|wrote):?\s*$|-{2,}\s*(?:mensagem original|original message|forwarded|mensagem encaminhada)|(?:de|from):\s.+@|_{10,})/i.test(line)) break
    // Gmail folds "Em qua., 2 de dez. … <a@b.c>" and "escreveu:" over two lines.
    if (/^\s*(?:em|on)\s.{0,200}\d.{0,200}<[^>]*(?:>|$)/i.test(line)) break
    out.push(line)
  }
  return out.join('\n').trim()
}

const plain = v => String(v ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

const STOP = /^(?:(?:por favor|ola|oi|bom dia|boa tarde) )*(?:(?:pare|parar|sair|stop|unsubscribe|remover?|remova|descadastrar|descadastre|cancelar|cancele)(?: (?:me|de|da|do|das|dos|a|o|os|as|meu|nosso|este|esse|lista|receber|enviar|mandar|contato|inscricao|e mails?|emails?|mensagens?))*|(?:nao (?:tenho|temos)|sem) interesse|nao quero (?:mais )?(?:receber|contato)(?: (?:mais|esses|estes|e mails?|emails?|mensagens?|contato))*)(?: (?:por favor|obrigad[oa]|grat[oa]))*$/
/** A reply whose first line only asks us to stop. Anything else goes to the agent, which reads the intent. */
export const asksToStop = text => STOP.test(plain(String(text ?? '').trim().split(/\r?\n/)[0]))

/** Did the lead really write this? A short quote must be a whole line, so "sim" is not found inside "assim". */
export function saidByLead(quote, said) {
  const q = plain(quote)
  if (!q) return false
  return (said ?? []).some(t => (q.length >= 12 ? ` ${plain(t)} `.includes(` ${q} `) : String(t).split(/\r?\n|[.!?]/).some(line => plain(line) === q)))
}

/**
 * Where this lead goes. Nothing here comes from the model's judgement.
 * @param {object} thread  the card's thread
 * @param {{ minScore: number, minConfidence: number, minCapital: number }} limits
 * @returns {{ route: 'discover' | 'call' | 'quote', score: number, confidence: number, size: 'large' | 'small' | 'unknown', why: string[] }}
 *   `discover`: keep talking; `call`: the booking link may go; `quote`: close the pilot by e-mail
 */
export function routeOf(thread, { minScore, minConfidence, minCapital }) {
  const profile = thread?.profile ?? {}
  const company = thread?.company
  const score = scoreOf(profile)
  const { confidence, parts } = confidenceOf({ company, profile, senders: thread?.senders })
  const size = company ? (isLarge(company, minCapital) ? 'large' : 'small') : 'unknown'
  const why = []
  const lacking = REQUIRED.filter(k => !profile[k])
  if (lacking.length) why.push(`falta saber: ${lacking.map(k => PROFILE[k].label).join(', ')}`)
  if (thread?.intent !== 'implement' || !thread?.intentQuote) why.push('o lead ainda não disse por e-mail que quer implementar')
  // A person looked at this lead and opened the calendar for it.
  if (thread?.callApproved) return { route: why.length ? 'discover' : 'call', score, confidence, size, why }
  if (size === 'unknown') why.push('falta o CNPJ, para confirmar a empresa')
  if (size === 'large') {
    if (score < minScore) why.push(`score ${score}, mínimo ${minScore}`)
    if (!parts.domain) why.push('falta confirmar que o lead é da empresa: peça que responda pelo e-mail corporativo dele')
    else if (confidence < minConfidence) why.push(`confiança ${confidence}, mínima ${minConfidence}`)
    return { route: why.length ? 'discover' : 'call', score, confidence, size, why }
  }
  return { route: size === 'small' && !why.length ? 'quote' : 'discover', score, confidence, size, why }
}

/** For the person who takes the call. */
export function profileText(thread) {
  const score = scoreOf(thread?.profile)
  const c = thread?.company
  return [
    `Prioridade ${priorityOf(score)} (score ${score}/100, confiança ${confidenceOf({ company: c, profile: thread?.profile, senders: thread?.senders }).confidence}/100)`,
    c && `${c.name}${c.trade ? ` (${c.trade})` : ''}: CNPJ ${c.status.toLowerCase()}, porte ${c.size.toLowerCase()}, capital R$ ${c.capital.toLocaleString('pt-BR')}, ${c.place}`,
    ...Object.entries(PROFILE).filter(([k]) => thread?.profile?.[k]).map(([k, f]) => `${f.label}: ${thread.profile[k]}`),
    thread?.intentQuote && `Nas palavras do lead: “${thread.intentQuote}”`,
    thread?.email && `E-mail: ${thread.email}`,
  ].filter(Boolean).join('\n')
}

/** The client's support material, from the plugin settings. */
export function materialsOf(settings, publicUrl) {
  let list = settings?.materials
  if (typeof list === 'string') { try { list = JSON.parse(list) } catch { list = [] } }
  return (Array.isArray(list) ? list : []).flatMap(m => {
    const url = /^\/(?!\/)/.test(m?.url ?? '') ? `${publicUrl ?? ''}${m.url}` : m?.url
    return m?.id && m.title && /^https?:\/\//.test(url ?? '') ? [{ id: String(m.id), title: String(m.title).slice(0, 120), description: String(m.description ?? '').slice(0, 240), when: String(m.when ?? '').slice(0, 200), url }] : []
  }).slice(0, 30)
}
