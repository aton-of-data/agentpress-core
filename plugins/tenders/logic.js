/**
 * Public tenders from the PNCP, the official portal of Lei 14.133. Code finds,
 * filters and de-duplicates; the model only says how well each one fits.
 * @module
 */
import { createHash } from 'node:crypto'
import { PRODUCT } from '../../packages/core/src/sdk.js'

const API = 'https://pncp.gov.br/api/consulta/v1/contratacoes/publicacao'
/** Notices a company can bid on, by the portal's codes. */
export const MODALITIES = Object.freeze({ 6: 'Pregão eletrônico', 4: 'Concorrência eletrônica', 8: 'Dispensa', 7: 'Pregão presencial', 5: 'Concorrência presencial' })

export const listOf = v => String(v ?? '').split(/[\n,;]+/).map(x => x.trim()).filter(Boolean)
const fold = v => String(v ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const words = v => fold(v).split(/[^a-z0-9]+/).filter(Boolean)
const SMALL = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'em', 'a', 'o', 'para', 'com', 'por'])
// Plurals and genders: "licença" also finds "licenciamento" and "licenças".
const root = w => (w.length > 5 ? w.slice(0, -2) : w)

/** Every word of one term is in the text: wide on purpose, the agent does the fine reading. */
export function matchesTerm(text, terms) {
  const have = words(text)
  return terms.find(t => {
    const need = words(t).filter(w => !SMALL.has(w))
    return need.length > 0 && need.every(w => have.some(h => (w.length > 5 ? h.startsWith(root(w)) : h === w || h === `${w}s`)))
  })
}

const clean = (v, n) => String(v ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n)

/** One row of the portal as our own fields; undefined when it has no usable identity. */
export function parseTender(x) {
  const key = String(x?.numeroControlePNCP ?? '')
  const [cnpj, year, seq] = [x?.orgaoEntidade?.cnpj, x?.anoCompra, x?.sequencialCompra].map(v => String(v ?? ''))
  if (!/^[0-9A-Z]{14}-\d-\d{1,9}\/\d{4}$/.test(key) || !/^[0-9A-Z]{14}$/.test(cnpj) || !/^\d{4}$/.test(year) || !/^\d{1,9}$/.test(seq)) return undefined
  const value = Number(x.valorTotalEstimado)
  return {
    key,
    data: {
      // What the model writes back: short, so it is copied right.
      ref: createHash('sha256').update(key).digest('hex').slice(0, 6), cnpj, year, seq,
      object: clean(x.objetoCompra, 700), organ: clean(x.orgaoEntidade.razaoSocial, 160),
      city: clean(x.unidadeOrgao?.municipioNome, 80), uf: clean(x.unidadeOrgao?.ufSigla, 2).toUpperCase(), modality: clean(x.modalidadeNome, 60),
      value: value > 0 ? value : null, deadline: /^\d{4}-\d\d-\d\dT\d\d:\d\d/.exec(x.dataEncerramentoProposta ?? '')?.[0] ?? null,
      // 1 is published; the others are revoked, annulled and suspended.
      open: Number(x.situacaoCompraId ?? 1) === 1,
      url: `https://pncp.gov.br/app/editais/${cnpj}/${year}/${seq}`,
    },
  }
}

/** The portal's times are Brasília's, without an offset. */
export const deadlineMs = t => (t.deadline ? Date.parse(`${t.deadline}:00-03:00`) : undefined)

export function wanted(t, { ufs = [], minValue = 0, minDays = 0, terms }, now = Date.now()) {
  if (!t.open) return false
  if (ufs.length && !ufs.includes(t.uf)) return false
  // A sealed budget has no value: it stays.
  if (t.value !== null && t.value < minValue) return false
  const end = deadlineMs(t)
  if (end !== undefined && end < now + minDays * 86_400_000) return false
  return !!matchesTerm(t.object, terms)
}

/** @returns {Promise<{ items: object[], pages: number }>} one page of what was published between two days (YYYYMMDD) */
export async function published(fetchFn, { from, to, modality, page }) {
  const q = new URLSearchParams({ dataInicial: from, dataFinal: to, codigoModalidadeContratacao: String(modality), pagina: String(page), tamanhoPagina: '50' })
  const res = await fetchFn(`${API}?${q}`, { headers: { accept: 'application/json', 'user-agent': PRODUCT.service } })
  // The portal's way to say that nothing was published.
  if (res.status === 204) return { items: [], pages: 0 }
  if (!res.ok) throw new Error(`PNCP HTTP ${res.status}`)
  const d = await res.json()
  if (!Array.isArray(d?.data)) throw new Error('PNCP respondeu em outro formato')
  return { items: d.data, pages: Number(d.totalPaginas) || 0 }
}

export async function tenderItems(fetchFn, t) {
  const res = await fetchFn(`https://pncp.gov.br/api/pncp/v1/orgaos/${t.cnpj}/compras/${t.year}/${t.seq}/itens?pagina=1&tamanhoPagina=15`, { headers: { accept: 'application/json', 'user-agent': PRODUCT.service } })
  if (!res.ok) throw new Error(`PNCP HTTP ${res.status}`)
  const list = await res.json()
  return (Array.isArray(list) ? list : []).slice(0, 15).map(i => ({ item: clean(i.descricao, 240), service: i.materialOuServico === 'S', quantity: Number(i.quantidade) || null, total: Number(i.valorTotal) || null }))
}

const DAY = 86_400_000
/** A day in Brasília, as the portal writes it. */
export const dayOf = ms => new Date(ms - 3 * 3_600_000).toISOString().slice(0, 10).replaceAll('-', '')

/** The sweep to continue, or a new one from the day the last complete sweep began. */
export function begin(state, now = Date.now()) {
  if (state?.from) return state
  return { ...state, i: 0, page: 1, startedAt: now, skipped: 0, from: dayOf(Math.max(state?.doneAt ?? now - 3 * DAY, now - 7 * DAY)), to: dayOf(now) }
}

/**
 * The next step: one page of one modality per call. A failure keeps the place; a page
 * that fails four times is left, and then the next sweep reads the same days again.
 */
export function advance(state, { modalities, pages, error, hours, now = Date.now() }) {
  const s = { ...state }
  if (error) {
    s.fails = (s.fails ?? 0) + 1
    s.pageFails = (s.pageFails ?? 0) + 1
    s.nextAt = now + Math.min(60, 2 ** Math.min(s.fails, 6)) * 60_000
    if (s.pageFails < 4) return s
    s.skipped = (s.skipped ?? 0) + 1
  } else Object.assign(s, { fails: 0, okAt: now, nextAt: 0, warned: false, pages })
  s.pageFails = 0
  if (s.page < (s.pages ?? 0)) { s.page++; return s }
  Object.assign(s, { i: s.i + 1, page: 1, pages: 0 })
  if (s.i < modalities.length) return s
  return { fails: s.fails, okAt: s.okAt, warned: s.warned, doneAt: s.skipped ? s.doneAt : s.startedAt, nextAt: Math.max(s.nextAt ?? 0, now + hours * 3_600_000) }
}

const brl = v => (v === null || v === undefined ? 'valor não divulgado' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }))
const day = t => (t.deadline ? `${t.deadline.slice(8, 10)}/${t.deadline.slice(5, 7)}/${t.deadline.slice(0, 4)} às ${t.deadline.slice(11, 16)}` : 'ver no edital')

/** The alert. Every fact and link comes from the portal's fields; only `reason` is the model's. */
export function digest(list) {
  const rows = [...list].sort((a, b) => (b.fit ?? -1) - (a.fit ?? -1))
  return {
    subject: rows.length === 1 ? `Licitação: ${rows[0].object.slice(0, 80)}` : `${rows.length} licitações de tecnologia abertas`,
    details: rows.map((t, i) => [
      `${i + 1}. ${t.object.slice(0, 300)}`,
      `Aderência: ${t.fit === undefined ? 'não avaliada pelo agente, confira' : `${t.fit}/100. ${t.reason}`}`,
      `${t.organ}${t.city ? `, ${t.city}/${t.uf}` : ''}`,
      `${t.modality} · ${brl(t.value)} · propostas até ${day(t)}`,
      t.url,
    ].join('\n')).join('\n\n'),
  }
}
