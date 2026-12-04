/**
 * Fresh-session prompt planning: close idle sections with extractive summaries
 * instead of replaying the full transcript into the model context.
 * @module
 */

/** @param {string} ts `YYYY-MM-DD HH:MM:SS` UTC */
export function parseUtcTimestamp(ts) {
  const [date, time] = String(ts ?? '').split(' ')
  if (!date || !time) return 0
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm, ss] = time.split(':').map(Number)
  return Date.UTC(y, m - 1, d, hh, mm, ss)
}

const clip = (s, max) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  return `${t.slice(0, max - 1)}…`
}

const EMAIL = /[a-z0-9.+_-]+@[a-z0-9.-]+\.[a-z]{2,}/i
const PHONE = /\+?\d[\d\s().-]{8,}\d/

/** @param {{ role: string, text: string }[]} messages */
export function summarizeSection(messages) {
  const users = messages.filter(m => m.role === 'user').map(m => m.text)
  const replies = messages.filter(m => m.role === 'assistant' || m.role === 'human')
  const picked = users.length <= 2 ? users : [users[0], users[users.length - 1]]
  const asks = []
  for (const ask of picked.map(t => clip(t, 80))) if (ask && !asks.includes(ask)) asks.push(ask)
  const lastReply = replies.length ? clip(replies[replies.length - 1].text, 110) : ''
  const contacts = []
  for (const m of messages) {
    if (m.role === 'system') continue
    const mail = String(m.text ?? '').match(EMAIL)
    if (mail && !contacts.includes(mail[0])) contacts.push(mail[0].slice(0, 48))
    const phone = String(m.text ?? '').match(PHONE)
    if (phone) {
      const p = phone[0].replace(/\s+/g, ' ').trim().slice(0, 20)
      if (!contacts.includes(p)) contacts.push(p)
    }
    if (contacts.length >= 2) break
  }
  const parts = []
  if (asks.length) parts.push(`Pediu: ${asks.join('; ')}`)
  if (contacts.length) parts.push(`Contato: ${contacts.join(', ')}`)
  if (lastReply) parts.push(`Ficou: ${lastReply}`)
  let summary = parts.join('. ') || 'Conversa anterior.'
  if (summary.length > 360) summary = `${summary.slice(0, 359)}…`
  return summary
}

const hasContact = s => /Contato:/.test(s.summary ?? '')

/**
 * Last four sections, plus up to two older ones that carry a contact.
 * A lead given before the recent window stays in the prompt.
 * @param {{ summary: string }[]} sections
 */
export function formatMemoryBlock(sections) {
  const contacts = sections.filter(hasContact).slice(-2)
  const recent = sections.slice(-4)
  const chosen = []
  const seen = new Set()
  for (const s of [...contacts, ...recent]) {
    if (seen.has(s)) continue
    seen.add(s)
    chosen.push(s)
  }
  chosen.sort((a, b) => sections.indexOf(a) - sections.indexOf(b))
  const render = rows => rows.map((s, i) => `${i + 1}. ${s.summary}`).join('\n')
  let rows = chosen
  while (render(rows).length > 900 && rows.length > 1) {
    const drop = rows.findIndex(s => !hasContact(s))
    if (drop < 0) break
    rows = rows.filter((_, i) => i !== drop)
  }
  let block = render(rows)
  if (block.length > 900) block = `${block.slice(0, 899)}…`
  return block
}

/** @param {{ role: string, text: string }[]} openMessages messages after the last closed watermark, before the current turn */
export function formatOpenTail(openMessages, historyTurns) {
  const filtered = openMessages.filter(m => m.role !== 'system')
  const tail = filtered.slice(-(historyTurns * 2))
  if (!tail.length) return ''
  return `[Seção atual]\n${tail.map(m => `${m.role === 'user' ? 'Cliente' : 'Atendimento'}: ${m.text}`).join('\n')}`
}

/**
 * @param {{ role: string, text: string, created_at?: string, id?: number }[]} allMessages newest user message is last
 * @param {number} idleMs
 */
export function conversationInactive(allMessages, idleMs) {
  if (allMessages.length < 2) return false
  const prev = allMessages[allMessages.length - 2]
  const cur = allMessages[allMessages.length - 1]
  if (!prev.created_at || !cur.created_at) return false
  return parseUtcTimestamp(cur.created_at) - parseUtcTimestamp(prev.created_at) >= idleMs
}

const watermarkOf = sections => {
  let w = 0
  for (const s of sections) {
    const id = s.untilMessageId ?? s.until_message_id ?? 0
    if (id > w) w = id
  }
  return w
}

/**
 * @param {{ message: string, allMessages: object[], sections: object[], idleMs: number, historyTurns: number }} input
 * @returns {{ prompt: string, newSection?: { summary: string, untilMessageId: number } }}
 */
export function planFreshSessionPrompt({ message, allMessages, sections, idleMs, historyTurns }) {
  const prior = allMessages.slice(0, -1)
  const inactive = conversationInactive(allMessages, idleMs)
  const wm = watermarkOf(sections)
  const open = prior.filter(m => (m.id ?? 0) > wm)

  let newSection
  let closed = sections
  if (inactive && open.length) {
    const untilMessageId = open[open.length - 1].id
    const summary = summarizeSection(open)
    newSection = { summary, untilMessageId }
    closed = [...sections, { summary, untilMessageId }]
  }

  const memory = formatMemoryBlock(closed)
  const parts = []
  if (memory) parts.push(`[Memória]\n${memory}`)
  if (!inactive) {
    const tail = formatOpenTail(open, historyTurns)
    if (tail) parts.push(tail)
  }
  parts.push(`[Mensagem atual do cliente]\n${message}`)
  const prompt = parts.length === 1 && parts[0].startsWith('[Mensagem atual') ? message : parts.join('\n\n')
  return { prompt, newSection }
}
