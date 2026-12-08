/**
 * The client's e-mails, dressed in its own theme (`spec.theme`): the same
 * colours, logo, corners and type as the chat. `spec.theme.email` holds what
 * only e-mail has (signature, footer, the fixed texts of each template), so it
 * is versioned and published together with Aparência.
 *
 * The markup is tables and inline styles because Outlook and Gmail ignore the
 * rest. Every e-mail also has a plain-text half with the same content.
 * @module
 */
import { luminance } from './brand.js'
import { translator } from './i18n.js'
import { trimSlashes } from './site.js'

/** `heading` and `closing` are the defaults a client may replace. `{empresa}` and `{horario}` are filled in. */
export const EMAIL_TEMPLATES = Object.freeze({
  first: { label: 'Primeiro contato', heading: 'Obrigado pelo interesse', closing: 'É só responder este e-mail.' },
  followup: { label: 'Lembrete sem resposta', heading: 'Ainda faz sentido para você?', closing: 'É só responder este e-mail. Se não for o momento, me avise e eu paro por aqui.' },
  reply: { label: 'Resposta ao lead', heading: 'Sobre a sua mensagem', closing: 'É só responder este e-mail.' },
  booking: { label: 'Link da agenda', heading: 'Vamos conversar?', closing: 'São 30 minutos, no horário que for melhor para você.' },
  invite: { label: 'Convite da reunião', heading: 'Reunião marcada', closing: 'O convite está anexado. Aceite para colocar na sua agenda.' },
  owner: { label: 'Aviso para a sua equipe', heading: 'Nova reunião na agenda', closing: 'O convite está anexado. Aceite para colocar na sua agenda.' },
})

export const EMAIL_LIMITS = Object.freeze({ heading: 120, closing: 400, signature: 300, footer: 500 })
const FOOTER = 'Você recebeu este e-mail porque deixou seu contato com {empresa}.'

const isHttps = v => { try { return new URL(v).protocol === 'https:' } catch { return false } }

/** @returns {string[]} problems in `theme.email` */
export function emailThemeProblems(email, where) {
  const plain = v => v && typeof v === 'object' && !Array.isArray(v)
  if (!plain(email)) return [`${where} precisa ser um objeto`]
  const p = []
  const text = (v, key, path) => {
    if (v !== undefined && v !== null && (typeof v !== 'string' || v.length > EMAIL_LIMITS[key])) p.push(`${path}: texto de até ${EMAIL_LIMITS[key]} caracteres`)
  }
  if (email.enabled !== undefined && typeof email.enabled !== 'boolean') p.push(`${where}.enabled é true ou false`)
  if (email.logo_url && !(typeof email.logo_url === 'string' && (isHttps(email.logo_url) || /^\/(?!\/)/.test(email.logo_url)))) p.push(`${where}.logo_url: endereço https`)
  text(email.signature, 'signature', `${where}.signature`)
  text(email.footer, 'footer', `${where}.footer`)
  if (email.templates === undefined) return p
  if (!plain(email.templates)) return [...p, `${where}.templates precisa ser um objeto`]
  for (const [id, t] of Object.entries(email.templates)) {
    if (!Object.hasOwn(EMAIL_TEMPLATES, id)) { p.push(`${where}.templates: modelo desconhecido: ${id}`); continue }
    if (!plain(t)) { p.push(`${where}.templates.${id} precisa ser um objeto`); continue }
    text(t.heading, 'heading', `${where}.templates.${id}.heading`)
    text(t.closing, 'closing', `${where}.templates.${id}.closing`)
  }
  return p
}

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const lines = v => esc(v).replace(/\r?\n/g, '<br>')
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))
const color = v => (/^#[0-9a-f]{6}$/i.test(v ?? '') ? v.toLowerCase() : undefined)
const mix = (a, b, share) => '#' + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * share).toString(16).padStart(2, '0')).join('')
const contrast = (a, b) => {
  const [hi, lo] = [luminance(rgb(a)), luminance(rgb(b))].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * The theme as e-mail colours. A dark client may carry the light defaults of
 * the colour pickers: a colour on the wrong side of the mode is dropped, and
 * text is always readable.
 */
export function emailPalette(theme = {}) {
  const dark = theme.mode === 'dark'
  const side = v => { const c = color(v); return c && (luminance(rgb(c)) < 0.2) === dark ? c : undefined }
  const bg = side(theme.background) ?? (dark ? '#0f1115' : '#f7f7f8')
  const surface = side(theme.surface) ?? (dark ? mix(bg, '#ffffff', 0.06) : '#ffffff')
  const own = color(theme.text)
  const text = own && contrast(own, surface) >= 4.5 && contrast(own, bg) >= 4.5 ? own : dark ? '#eceef2' : '#16181d'
  const accent = color(theme.accent) ?? '#2f5bea'
  return {
    dark, bg, surface, text, accent,
    accent2: color(theme.accent_2) ?? accent,
    onAccent: contrast('#ffffff', accent) >= 4 ? '#ffffff' : '#111318',
    link: contrast(accent, surface) >= 4 && contrast(accent, bg) >= 4 ? accent : text,
    muted: mix(text, bg, 0.3), line: mix(surface, text, 0.14), soft: mix(surface, accent, 0.1),
  }
}

const FONTS = {
  system: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif",
  rounded: "ui-rounded,'SF Pro Rounded',Nunito,-apple-system,'Segoe UI',Arial,sans-serif",
  serif: "Georgia,'Times New Roman',serif",
}
const RADIUS = { square: [6, 4], round: [22, 14] }

/**
 * @param {object} client
 * @param {object} client.spec        the client's spec (name, theme, channels)
 * @param {string} client.slug
 * @param {string} [client.publicUrl] absolute address of this installation
 * @param {boolean} [client.preview] accept a local http address too: the person looking is on it
 * @param {keyof typeof EMAIL_TEMPLATES} template
 * @param {object} data
 * @param {string} [data.intro]       the agent's own words
 * @param {{ label: string }[]} [data.slots]
 * @param {string} [data.replyTo]     makes each time a button that opens the answer, ready to send
 * @param {string} [data.subject]
 * @param {{ title: string, description?: string, url: string }} [data.material]  support material, as a card
 * @param {{ label: string, url: string }} [data.cta]  the one button of the e-mail
 * @param {string} [data.heading]     replaces the template's heading; `closing` and `footer` work the same
 * @param {string} [data.when]        the booked time
 * @param {string} [data.link]        the call's address
 * @param {string} [data.details]     what is known of the lead (`owner` only)
 * @returns {{ text: string, html?: string }} no `html` when the client turned the look off
 */
export function renderEmail({ spec, slug, publicUrl, preview = false }, template, data = {}) {
  const base = EMAIL_TEMPLATES[template]
  if (!base) throw new Error(`unknown e-mail template ${template}`)
  const theme = spec?.theme ?? {}
  const mail = theme.email ?? {}
  // Fixed texts follow the CLIENT's language; what the client wrote (theme.email, data) is never translated.
  const t = translator(spec?.language)
  const name = String(theme.title || spec?.name || slug || '')
  const fill = v => String(v ?? '').trim().replace(/\{(empresa|horario)\}/g, (_, k) => (k === 'empresa' ? name : data.when ?? ''))
  const own = mail.templates?.[template] ?? {}
  const heading = fill(data.heading || own.heading || t(base.heading))
  const closing = fill(data.closing || own.closing || t(base.closing))
  const signature = template === 'owner' ? '' : fill(data.signature || mail.signature)
  const footer = template === 'owner' ? '' : fill(data.footer || mail.footer || t(FOOTER))
  const intro = String(data.intro ?? '').trim().slice(0, 6000)
  const details = String(data.details ?? '').trim()
  const slots = data.slots ?? []
  const web = v => /^https?:\/\//i.test(v?.url ?? '') ? v : undefined
  const material = web(data.material)
  const cta = web(data.cta)
  const link = /^https?:\/\//i.test(data.link ?? '') ? data.link : ''

  const text = [
    intro,
    data.when ? `${heading}: ${data.when}.${data.link ? `\n${t('Link')}: ${data.link}` : ''}` : '',
    details,
    slots.length ? `${t('Horários livres:')}\n${slots.map(s => `• ${s.label}`).join('\n')}` : '',
    material ? `${t('Material')}: ${material.title}\n${material.url}` : '',
    cta ? `${cta.label}: ${cta.url}` : '',
    closing, signature, footer && `--\n${footer}`,
  ].filter(Boolean).join('\n\n')
  if (mail.enabled === false) return { text }

  const site = isHttps(publicUrl) || (preview && publicUrl) ? trimSlashes(publicUrl) : ''
  const c = emailPalette(theme)
  const [radius, small] = RADIUS[theme.radius] ?? [16, 10]
  const family = String(theme.font_family ?? '').replace(/[^\p{L}\p{N} _-]/gu, '').trim()
  const font = `${family ? `'${family}',` : ''}${FONTS[theme.font] ?? FONTS.system}`
  // Gmail and Outlook do not draw SVG: without a bitmap logo the initial takes its place.
  const logo = [mail.logo_url, theme.logo_url].map(v => (/^\/(?!\/)/.test(v ?? '') ? site && site + v : isHttps(v) ? v : '')).find(v => v && !/\.svgz?(?:[?#]|$)/i.test(v))
  const mark = logo
    ? `<img src="${esc(logo)}" height="40" alt="" style="display:block;height:40px;max-width:160px;border:0;border-radius:${small}px">`
    : `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="40" height="40" align="center" bgcolor="${c.accent}" style="width:40px;height:40px;border-radius:${small}px;background:${c.accent};color:${c.onAccent};font:700 18px/40px ${font}">${esc([...name][0]?.toUpperCase() ?? '')}</td></tr></table>`
  const para = (v, style = '') => (v ? `<p style="margin:0 0 18px;font:16px/1.6 ${font};color:${c.text};${style}">${v}</p>` : '')
  const button = (href, label) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px"><tr><td bgcolor="${c.accent}" style="border-radius:${small}px;background:${c.accent}"><a href="${esc(href)}" style="display:inline-block;padding:13px 22px;font:600 15px/1.2 ${font};color:${c.onAccent};text-decoration:none">${esc(label)}</a></td></tr></table>`
  const answer = s => `mailto:${encodeURIComponent(data.replyTo).replace(/%40/g, '@')}?subject=${encodeURIComponent(/^re:/i.test(data.subject ?? '') ? data.subject : `Re: ${data.subject ?? heading}`)}&body=${encodeURIComponent(t('Pode ser {label}.', { label: s.label }))}`
  const slotRow = s => {
    const pad = 'display:block;padding:13px 16px;text-decoration:none'
    const label = `${pad};font:600 15px/1.3 ${font};color:${c.text}`
    const href = data.replyTo && esc(answer(s))
    return `<tr><td bgcolor="${c.soft}" style="border:1px solid ${c.line};border-left:4px solid ${c.accent};border-radius:${small}px;background:${c.soft}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td>${href
      ? `<a href="${href}" style="${label}">${esc(s.label)}</a></td><td align="right" style="white-space:nowrap"><a href="${href}" style="${pad};padding-left:0;font:15px/1.3 ${font};color:${c.text}">${t('Escolher')}&nbsp;→</a>`
      : `<span style="${label}">${esc(s.label)}</span>`}</td></tr></table></td></tr><tr><td height="8" style="height:8px;line-height:8px;font-size:0">&nbsp;</td></tr>`
  }
  const chat = site && template !== 'owner' && spec?.channels?.web?.enabled !== false ? `${site}/c/${encodeURIComponent(slug)}` : ''
  const fontCss = /^https:\/\/fonts\.googleapis\.com\/css2?\?/.test(theme.font_url ?? '') ? `<link rel="stylesheet" href="${esc(theme.font_url)}">` : ''
  const scheme = c.dark ? 'dark' : 'light'

  const html = `<!doctype html>
<html lang="${esc(spec?.language ?? 'pt-BR')}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="${scheme}"><meta name="supported-color-schemes" content="${scheme}"><title>${esc(data.subject || heading)}</title>${fontCss}</head>
<body style="margin:0;padding:0;background:${c.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc((data.when ? `${heading}: ${data.when}` : intro).replace(/\s+/g, ' ').slice(0, 140))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${c.bg}" style="background:${c.bg}"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td style="padding:0 4px 18px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="padding-right:12px">${mark}</td><td style="font:700 16px/1.3 ${font};color:${c.text}">${esc(name)}${theme.tagline ? `<br><span style="font-weight:400;font-size:13px;color:${c.muted}">${esc(theme.tagline)}</span>` : ''}</td></tr></table></td></tr>
<tr><td bgcolor="${c.surface}" style="background:${c.surface};border:1px solid ${c.line};border-radius:${radius}px;overflow:hidden">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td width="72%" height="4" bgcolor="${c.accent}" style="height:4px;line-height:4px;font-size:0">&nbsp;</td><td height="4" bgcolor="${c.accent2}" style="height:4px;line-height:4px;font-size:0">&nbsp;</td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:28px 26px 10px">
<h1 style="margin:0 0 16px;font:700 23px/1.3 ${font};color:${c.text}">${esc(heading)}</h1>
${para(lines(intro))}
${data.when ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px"><tr><td bgcolor="${c.soft}" style="padding:16px 18px;border:1px solid ${c.line};border-left:4px solid ${c.accent};border-radius:${small}px;background:${c.soft};font:700 18px/1.3 ${font};color:${c.text}">${esc(data.when)}</td></tr></table>` : ''}
${para(lines(details))}
${link ? button(link, t('Entrar na chamada')) : para(data.link ? esc(data.link) : '')}
${slots.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 10px;border-collapse:separate">${slots.map(slotRow).join('')}</table>` : ''}
${material ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px"><tr><td bgcolor="${c.soft}" style="padding:16px 18px;border:1px solid ${c.line};border-left:4px solid ${c.accent};border-radius:${small}px;background:${c.soft}"><a href="${esc(material.url)}" style="font:700 16px/1.4 ${font};color:${c.text};text-decoration:none">${esc(material.title)}</a>${material.description ? `<br><span style="font:14px/1.5 ${font};color:${c.text}">${esc(material.description)}</span>` : ''}<br><a href="${esc(material.url)}" style="display:inline-block;padding-top:8px;font:600 14px/1.4 ${font};color:${c.text}">${t('Abrir material')}</a></td></tr></table>` : ''}
${cta ? button(cta.url, cta.label) : ''}
${para(lines(closing))}
${para(lines(signature), 'font-weight:600')}
${template === 'owner' && site ? button(`${site}/press/studio/#/t/${encodeURIComponent(slug)}/quadro`, t('Abrir o quadro')) : ''}
</td></tr></table></td></tr>
<tr><td style="padding:18px 6px;font:13px/1.6 ${font};color:${c.muted}">${lines(footer)}${chat ? `${footer ? '<br>' : ''}<a href="${esc(chat)}" style="color:${c.link}">${t('Falar no chat')}</a>` : ''}</td></tr>
</table></td></tr></table></body></html>`
  return { text, html }
}

/** Example content for the Studio preview. */
export function sampleEmail(template) {
  const when = 'seg., 07/12, 09:00'
  if (template === 'invite') return { when, link: 'https://meet.example.com/abc' }
  if (template === 'owner') return { when, link: 'https://meet.example.com/abc', details: 'Nome: Ana Souza\nE-mail: ana@example.com\nInteresse: conhecer o produto' }
  const material = { title: 'Guia do piloto', description: 'As etapas, do primeiro caso à decisão.', url: 'https://example.com/guia' }
  return {
    subject: 'Nossa conversa', ...(template === 'first' || template === 'reply' ? { material } : {}),
    ...(template === 'booking' ? { cta: { label: 'Escolher horário', url: 'https://example.com/agenda' } } : {}),
    intro: {
      first: 'Oi, Ana! Vi que você quer melhorar o atendimento da loja. Em qual canal chegam mais mensagens hoje?',
      followup: 'Oi, Ana! Fiquei com uma dúvida: o atendimento continua sendo prioridade neste mês?',
      reply: 'Faz sentido, Ana. Pelo que você contou, o maior peso são as perguntas repetidas sobre troca. Separei um guia curto sobre isso.',
      booking: 'Combinado, Ana. O próximo passo é desenhar o piloto com o nosso time.',
    }[template],
  }
}
