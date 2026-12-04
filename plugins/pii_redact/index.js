import { definePressPlugin, scrubSecrets } from '../../packages/core/src/sdk.js'

const RULES = [
  [/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF removido]'],
  [/\b(?:\d[ -]?){13,19}\b/g, '[cartão removido]'],
  [/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, '[CNPJ removido]'],
]

export function redact(text) {
  let out = scrubSecrets(text, '[chave removida]')
  for (const [re, sub] of RULES) out = out.replace(re, sub)
  return out
}

export default definePressPlugin({
  id: 'pii_redact',
  name: 'Remover dados sensíveis',
  description: 'Apaga CPF, CNPJ, números de cartão e chaves de API da mensagem antes de ela chegar ao modelo.',
  version: '1.0.0',
  category: 'segurança',
  permissions: ['prompt:modify'],
  hooks: {
    inbound(text) {
      const clean = redact(text)
      return clean === text ? undefined : { text: `${clean}\n\n(O sistema removeu dados sensíveis desta mensagem. Não peça esses dados pelo chat.)` }
    },
  },
})
