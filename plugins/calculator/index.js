import { definePressPlugin } from '../../packages/core/src/sdk.js'

/** Arithmetic without eval: numbers, + - * / % ** and parentheses. */
export function evaluate(expr) {
  const src = String(expr).replace(/,/g, '.').replace(/\s+/g, '')
  if (src.length > 200) throw new Error('expressão longa demais')
  let i = 0
  const peek = () => src[i]
  const num = () => {
    const m = /^\d+(\.\d+)?/.exec(src.slice(i))
    if (!m) throw new Error(`esperava número na posição ${i}`)
    i += m[0].length
    return Number(m[0])
  }
  const atom = () => {
    if (peek() === '(') { i++; const v = add(); if (src[i++] !== ')') throw new Error('parêntese não fechado'); return v }
    if (peek() === '-') { i++; return -atom() }
    if (peek() === '+') { i++; return atom() }
    return num()
  }
  const pow = () => { const b = atom(); if (src.startsWith('**', i)) { i += 2; return b ** unary() } return b }
  const unary = () => (peek() === '-' ? (i++, -pow()) : pow())
  const mul = () => {
    let v = unary()
    while (['*', '/', '%'].includes(peek()) && !src.startsWith('**', i)) {
      const op = src[i++]
      const r = unary()
      v = op === '*' ? v * r : op === '/' ? v / r : v % r
    }
    return v
  }
  const add = () => { let v = mul(); while (peek() === '+' || peek() === '-') { const op = src[i++]; const r = mul(); v = op === '+' ? v + r : v - r } return v }
  const v = add()
  if (i !== src.length) throw new Error(`caractere inesperado: ${src[i]}`)
  if (!Number.isFinite(v)) throw new Error('resultado não finito')
  return v
}

export default definePressPlugin({
  id: 'calculator',
  name: 'Calculadora',
  description: 'Contas exatas (somas, descontos, parcelas). Evita o modelo fazer conta de cabeça.',
  version: '1.0.0',
  category: 'utilidades',
  tools: [{
    name: 'calculator_calculate',
    formerly: ['calculate'],
    description: 'Calcula uma expressão aritmética exata. Suporta + - * / % ** e parênteses. Ex.: 1200*0.95 ou 3000*0.0199/(1-(1+0.0199)**-12)',
    parameters: { expression: { type: 'string', description: 'expressão aritmética' } },
    required: ['expression'],
    execute({ expression }) {
      const value = evaluate(expression)
      return { expression, value: Math.round(value * 100) / 100 }
    },
  }],
})
