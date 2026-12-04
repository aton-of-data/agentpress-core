// A contact list exported from Excel, Google Sheets or a CRM → rows of lead fields.

const FIELDS = {
  name: ['nome', 'name', 'nome completo', 'full name', 'contato', 'contact', 'contact name', 'responsavel', 'lead', 'nombre', 'nombre completo'],
  first: ['first name', 'primeiro nome', 'firstname', 'primer nombre', 'nombres'],
  last: ['last name', 'sobrenome', 'lastname', 'ultimo nome', 'apellido', 'apellidos'],
  email: ['email', 'e mail', 'email address', 'endereco de email', 'work email', 'email corporativo', 'email comercial', 'correo', 'correo electronico'],
  phone: ['telefone', 'phone', 'celular', 'whatsapp', 'fone', 'tel', 'mobile', 'mobile phone', 'work phone', 'phone number', 'numero', 'telefone celular', 'telefone whatsapp', 'telefono', 'movil', 'telefono movil'],
  company: ['empresa', 'company', 'company name', 'organizacao', 'organization', 'razao social', 'nome fantasia', 'nome da empresa', 'conta', 'account', 'compania'],
  interest: ['interesse', 'interest', 'observacao', 'observacoes', 'obs', 'notas', 'notes', 'nota', 'mensagem', 'message', 'segmento', 'nicho', 'interes', 'mensaje'],
}
const plain = v => String(v ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Excel in Brazil saves CSV in Windows-1252: not valid UTF-8, so it is tried second. */
export function decodeCsv(buffer) {
  const b = new Uint8Array(buffer)
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b) } catch { return new TextDecoder('windows-1252').decode(b) }
}

/** Cells of every non-empty line. Quoted cells may hold the separator, quotes ("") and line breaks. */
export function parseCsv(input) {
  const text = String(input).replace(/^﻿/, '').replace(/^sep=(.)\r?\n/i, '')
  const head = text.split(/\r?\n/).find(l => l.trim()) ?? ''
  const sep = [';', ',', '\t'].reduce((a, b) => (head.split(b).length > head.split(a).length ? b : a))
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const endCell = () => { row.push(cell.trim()); cell = '' }
  const endRow = () => { endCell(); if (row.some(Boolean)) rows.push(row); row = [] }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = '' }
    else if (c === sep) endCell()
    else if (c === '\n') endRow()
    else if (c !== '\r') cell += c
  }
  endRow()
  return rows
}

/** @returns {{ leads: object[], columns: Record<string, string> }} `columns`: the header used for each field */
export function leadsFromCsv(text) {
  const [header, ...rows] = parseCsv(text)
  if (!header) throw new Error('o arquivo está vazio')
  const names = header.map(plain)
  const at = {}
  for (const [field, aliases] of Object.entries(FIELDS)) {
    const i = aliases.map(a => names.indexOf(a)).find(x => x >= 0)
    if (i !== undefined) at[field] = i
  }
  if (at.email === undefined && at.phone === undefined) throw new Error('a primeira linha precisa ter os nomes das colunas, com “email” ou “telefone”')
  const leads = rows.map(r => {
    const get = f => (at[f] === undefined ? '' : r[at[f]] ?? '')
    return { name: get('name') || `${get('first')} ${get('last')}`.trim(), email: get('email'), phone: get('phone'), company: get('company'), interest: get('interest') }
  })
  return { leads, columns: Object.fromEntries(Object.entries(at).map(([f, i]) => [f, header[i]])) }
}
