/**
 * Lead fields, cleaned the same way whether they come from a chat, the Studio
 * form or an imported list.
 * @module
 */
const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i

/** A usable e-mail, or undefined. */
export function normalizeEmail(v) {
  const s = String(v ?? '').trim().toLowerCase()
  return s && s.length <= 254 && EMAIL.test(s) ? s : undefined
}

/** A phone with 10 to 15 digits (DDD + number, optionally a country code), kept as digits with a leading +. */
export function normalizePhone(v) {
  const s = String(v ?? '').trim()
  if (!s || /[a-z]/i.test(s.replace(/whats ?app|cel(ular)?|tel(efone)?/gi, ''))) return undefined
  const digits = s.replace(/\D/g, '')
  if (digits.length < 10 || digits.length > 15 || /^(\d)\1+$/.test(digits)) return undefined
  return s.startsWith('+') || digits.length > 11 ? `+${digits}` : digits
}

/** Plain text only: no markup reaches Studio → Leads. */
export const plainText = (v, n) => String(v ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n)

/** @returns {{ name?: string, email?: string, phone?: string, company?: string, interest?: string } | undefined} undefined when there is no way to reach the person */
export function cleanLead(row) {
  const email = normalizeEmail(row?.email)
  const phone = normalizePhone(row?.phone)
  if (!email && !phone) return undefined
  const opt = (v, n) => plainText(v, n) || undefined
  return { email, phone, name: opt(row.name, 120), company: opt(row.company, 120), interest: opt(row.interest, 300) }
}

/** Who a lead is: the e-mail, or the phone when there is none (a company's phone is shared by many people). */
export const leadKey = lead => (lead.email ? { email: String(lead.email).toLowerCase() } : lead.phone ? { phone: lead.phone } : undefined)

export const REMOVED = 'Lead removido da lista por uma pessoa: não entre em contato.'
