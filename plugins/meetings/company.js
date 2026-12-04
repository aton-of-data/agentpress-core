/**
 * Who the company really is: CNPJ checked in the public registry, its size, and
 * how sure we are that the lead belongs to it.
 *
 * A CNPJ is public: anyone can type a bank's. It proves the company exists, not
 * that the lead works there. That comes from the mailbox: a corporate domain
 * that is the company's name, from which somebody answered.
 * @module
 */
import { PRODUCT } from '../../packages/core/src/sdk.js'

const SOURCES = ['https://brasilapi.com.br/api/cnpj/v1/', 'https://minhareceita.org/']

/** 14 characters. Since July 2026 the first 12 may be letters. */
export const cleanCnpj = v => String(v ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '')

/** Check digits: modulo 11 over character code minus 48, which covers both formats. */
export function validCnpj(v) {
  const c = cleanCnpj(v)
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1+$/.test(c)) return false
  const digit = n => {
    let sum = 0
    for (let i = 0; i < n; i++) sum += (c.charCodeAt(i) - 48) * (((n - 1 - i) % 8) + 2)
    return sum % 11 < 2 ? 0 : 11 - (sum % 11)
  }
  return digit(12) === Number(c[12]) && digit(13) === Number(c[13])
}

/** Is this CNPJ in what the lead wrote, with or without punctuation? */
export const cnpjWritten = (cnpj, said) => (said ?? []).some(t => [...String(t).toUpperCase().matchAll(/[0-9A-Z]{2}[.\s]?[0-9A-Z]{3}[.\s]?[0-9A-Z]{3}[\/\s]?[0-9A-Z]{4}[-\s]?\d{2}/g)].some(m => cleanCnpj(m[0]) === cleanCnpj(cnpj)))

/** @returns {Promise<object | null>} the public record, without partners; null when the registry does not know it */
export async function lookupCnpj(fetchFn, cnpj) {
  let last
  for (const base of SOURCES) {
    try {
      const res = await fetchFn(base + cleanCnpj(cnpj), { headers: { accept: 'application/json', 'user-agent': PRODUCT.service }, signal: AbortSignal.timeout(10_000) })
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const d = await res.json()
      if (cleanCnpj(d.cnpj) !== cleanCnpj(cnpj)) throw new Error('resposta de outro CNPJ')
      return {
        cnpj: cleanCnpj(cnpj), name: String(d.razao_social ?? '').slice(0, 160), trade: String(d.nome_fantasia ?? '').slice(0, 160),
        active: Number(d.situacao_cadastral) === 2, status: String(d.descricao_situacao_cadastral ?? '').slice(0, 40),
        size: String(d.porte ?? '').slice(0, 40), simples: d.opcao_pelo_simples === true || d.opcao_pelo_mei === true,
        capital: Number(d.capital_social) || 0, activity: String(d.cnae_fiscal_descricao ?? '').slice(0, 160), place: [d.municipio, d.uf].filter(Boolean).join('/').slice(0, 80),
      }
    } catch (e) { last = e }
  }
  throw new Error(`consulta de CNPJ fora do ar (${last?.message ?? 'sem resposta'})`)
}

/** Large by the registry, not by what the lead says. */
export const isLarge = (company, minCapital) => !!company?.active && /^demais$/i.test(company.size) && !company.simples && company.capital >= minCapital

const FREE = /^(?:gmail|googlemail|hotmail|outlook|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|pm|gmx|zoho|mail|uol|bol|terra|ig|globo|r7|zipmail|oi|yandex|tutanota|fastmail|hey|duck|mailinator|yopmail|guerrillamail|tempmail|10minutemail|resend)$/i
const STOP = new Set(['sa', 's', 'a', 'ltda', 'me', 'epp', 'eireli', 'cia', 'companhia', 'e', 'de', 'da', 'do', 'das', 'dos', 'em', 'the', 'and', 'inc', 'brasil', 'brasileira', 'brasileiro', 'grupo', 'holding', 'participacoes', 'servicos', 'comercio', 'industria', 'direcao', 'geral', 'matriz', 'filial', 'recuperacao', 'judicial'])
const tokens = v => String(v ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

/**
 * `ana@mail.lojas-sol.com.br` → `lojassol`; undefined for free mail. Only endings where the
 * real company usually holds its own name: `petrobras.shop` or `petrobras.com.xyz` prove nothing.
 */
export function domainLabel(email) {
  const host = /@([a-z0-9.-]+)$/i.exec(String(email ?? '').trim())?.[1]?.toLowerCase() ?? ''
  const label = /(?:^|\.)([a-z0-9-]+)\.(?:com|(?:com|ind|coop|gov|edu|b|jus|leg|mp)\.br)$/.exec(host)?.[1]
  return label && !FREE.test(label) ? label.replace(/-/g, '') : undefined
}

/**
 * Is the domain the company's own name? It must be the whole name or a run of its
 * words, or its initials: `petrobras-contato.com` is not Petrobras.
 */
export function domainIsCompany(label, names) {
  if (!label) return false
  return names.some(name => {
    const all = tokens(name)
    const main = all.filter(t => !STOP.has(t))
    for (const list of [main, all.filter(t => !/^(?:sa|s|a|ltda|me|epp|eireli)$/.test(t))]) {
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j <= list.length; j++) {
        const run = list.slice(i, j).join('')
        // A lone generic word ("banco", "loja") is not a name.
        if (run === label && run.length >= 4 && (j - i > 1 || !GENERIC.has(run))) return true
      }
      const initials = list.map(t => t[0]).join('')
      if (list.length >= 2 && initials === label) return true
    }
    const initials = all.filter(t => !/^(?:sa|s|a|ltda|me|epp|eireli|de|da|do|das|dos|e)$/.test(t)).map(t => t[0]).join('')
    return initials.length >= 2 && initials === label
  })
}
const GENERIC = new Set(['banco', 'loja', 'lojas', 'clinica', 'hospital', 'escola', 'mercado', 'supermercado', 'farmacia', 'hotel', 'auto', 'posto', 'construtora', 'imobiliaria', 'transportes', 'tecnologia', 'solucoes', 'consultoria', 'distribuidora', 'alimentos', 'saude', 'digital', 'energia', 'seguros', 'agencia', 'studio', 'associacao', 'instituto', 'centro', 'casa', 'sistemas', 'global', 'nacional'])

/** 0 to 100, with the parts that made it. `senders` are the mailboxes that answered us. */
export function confidenceOf({ company, profile, senders = [] }) {
  const labels = senders.map(domainLabel).filter(Boolean)
  // What the lead calls the company does not count here: whoever lies about it would match their own domain.
  const official = [company?.name, company?.trade].filter(Boolean)
  const said = new Set(tokens(profile?.company).filter(t => !STOP.has(t) && !GENERIC.has(t)))
  const parts = {
    cnpj: company?.active ? 40 : 0,
    name: official.some(n => tokens(n).some(t => said.has(t))) ? 15 : 0,
    domain: official.length && labels.some(l => domainIsCompany(l, official)) ? 25 : 0,
    corporate: labels.length ? 10 : 0,
    replied: senders.length ? 10 : 0,
  }
  return { confidence: Object.values(parts).reduce((a, b) => a + b, 0), parts }
}
