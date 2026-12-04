/**
 * Offline model adapter: a deterministic stand-in for DeepSeek so the whole
 * platform (Studio, channels, plugins, tool calls, the real dsh agent loop)
 * runs with no API key. It also isolates HARNESS overhead in benchmarks: the
 * latency it adds is zero, so whatever a turn costs here is our code + dsh.
 *
 * Behaviour per turn: if a knowledge tool is available and no tool has run
 * since the last customer message, call it with that message; otherwise answer
 * by quoting the best passage the tool returned.
 *
 * @module
 */

import { KNOWLEDGE_TOOL } from './policy.js'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { translator } from './i18n.js'

export const OFFLINE_PROVIDER = 'press-offline'

const textOf = m => (Array.isArray(m?.content) ? m.content : [])
  .filter(b => b?.type === 'text').map(b => b.text).join('\n')

const approxTokens = s => Math.ceil(String(s).length / 4)

export class OfflineAdapter extends LlmAdapter {
  providerInfo(provider) { return { id: provider, name: 'Offline (sem chave)' } }

  listModels() { return Promise.resolve([{ provider: OFFLINE_PROVIDER, id: 'offline', name: 'offline' }]) }

  resolveModel(provider, model) {
    return Promise.resolve({ provider, id: model, name: model, contextWindow: 128000 })
  }

  async *stream(options) {
    const msgs = options.messages ?? []
    let lastUser = -1
    for (let i = msgs.length - 1; i >= 0; i--) {
      const t = textOf(msgs[i])
      if (msgs[i].role === 'user' && t && !t.trimStart().startsWith('<system-reminder>')) { lastUser = i; break }
    }
    // The client's language, from the platform rules the runtime wrote into the system prompt.
    const system = options.system ?? msgs.filter(m => m.role === 'system').map(textOf).join('\n')
    const t = translator(/idioma do atendimento: ([\w-]+)/.exec(system)?.[1])
    const question = lastUser >= 0 ? textOf(msgs[lastUser]).split('\n').pop() : ''
    const toolsAfter = msgs.slice(lastUser + 1).filter(m => m.role === 'tool')
    const kb = (options.tools ?? []).find(t => t.name === KNOWLEDGE_TOOL)
    const promptTokens = approxTokens(JSON.stringify(msgs)) + approxTokens(JSON.stringify(options.tools ?? []))
    if ((options.tools ?? []).some(t => t.name === 'kb_overview')) {
      yield* assistantTurn(question, toolsAfter, promptTokens)
      return
    }

    if (kb && toolsAfter.length === 0 && question) {
      const id = `offline_${Date.now().toString(36)}`
      const args = JSON.stringify({ query: question })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name: KNOWLEDGE_TOOL, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: KNOWLEDGE_TOOL, arguments: args } }
      yield { type: 'usage', usage: { inputTokens: promptTokens, outputTokens: approxTokens(args) } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }

    let answer = t('Estou em modo offline (sem chave de modelo). Posso responder com base nos documentos cadastrados — tente perguntar sobre horários, preços ou serviços.')
    const raw = toolsAfter.map(textOf).join('\n')
    try {
      const hits = JSON.parse(raw)?.hits ?? []
      if (hits.length) {
        const best = hits[0]
        const passage = String(best.text).replace(/^#+ .*\n/gm, '').trim().slice(0, 600)
        answer = `${t('Pelo que encontrei em "{title}":', { title: best.title })}\n\n${passage}${hits.length > 1 ? `\n\n${t('(Também há informações em: {titles}.)', { titles: hits.slice(1).map(h => h.title).join(', ') })}` : ''}`
      } else if (raw) answer = t('Não encontrei isso nos documentos. Posso te passar para a equipe?')
    } catch { /* non-JSON tool output: keep the default */ }

    yield { type: 'block-start', index: 0, blockType: 'text' }
    for (const piece of answer.match(/.{1,40}(\s|$)/gs) ?? [answer]) yield { type: 'text-delta', index: 0, text: piece }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: answer } }
    yield { type: 'usage', usage: { inputTokens: promptTokens, outputTokens: approxTokens(answer) } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/**
 * The knowledge assistant without a model: a URL imports it, a question (or
 * "buscar …") tests retrieval, anything else shows the overview. Then one
 * plain-language summary of the tool result. Enough to build a RAG offline.
 */
function* toolCall(name, args, promptTokens) {
  const id = `offline_${Date.now().toString(36)}`
  const json = JSON.stringify(args)
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: json }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: json } }
  yield { type: 'usage', usage: { inputTokens: promptTokens, outputTokens: approxTokens(json) } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

function* say(text, promptTokens) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  for (const piece of text.match(/.{1,40}(\s|$)/gs) ?? [text]) yield { type: 'text-delta', index: 0, text: piece }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: { inputTokens: promptTokens, outputTokens: approxTokens(text) } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function* assistantTurn(question, toolsAfter, promptTokens) {
  const q = String(question ?? '').trim()
  if (toolsAfter.length === 0 && q) {
    const url = /https?:\/\/[^\s)>"']+/.exec(q)?.[0]
    const collection = /cole[cç][aã]o\s+["']?([a-z0-9-]+)/i.exec(q)?.[1]?.toLowerCase()
    if (url) return yield* toolCall('kb_import_url', { url, ...(collection ? { collection } : {}), max_pages: /\b(site|todas|páginas|paginas|crawl)\b/i.test(q) ? 10 : 1 }, promptTokens)
    const m = /^(buscar|busque|testar|teste|pesquisar|pesquise)\s*:?\s*(.+)$/i.exec(q)
    if (m || q.endsWith('?')) return yield* toolCall('kb_search', { query: (m ? m[2] : q).slice(0, 300) }, promptTokens)
    return yield* toolCall('kb_overview', {}, promptTokens)
  }
  let data
  try { data = JSON.parse(toolsAfter.map(textOf).join('\n')) } catch { data = undefined }
  let text = 'Modo offline (sem chave de modelo): eu entendo três coisas — cole uma URL para importar ("importe o site https://…" segue links), faça uma pergunta terminada em "?" para testar a busca, ou peça o resumo do conhecimento.'
  if (data?.error) text = `Não consegui: ${data.error}`
  else if (data?.collections) {
    text = `**${data.client}** · backend ${data.backend} · embeddings: ${data.embeddings}\n\n` +
      (data.collections.length ? data.collections.map(c => `- **${c.slug}**: ${c.docs} documentos`).join('\n') : '- nenhuma coleção ainda') +
      `\n\nConectores: ${data.connectors.filter(c => c.enabled).map(c => c.name).join(', ') || 'nenhum ligado'}.\n\n${text}`
  } else if (data?.saved) {
    text = `Importei ${data.saved.length} página(s) na coleção **${data.collection}**:\n${data.saved.map(s => `- ${s.title} (${s.chars} caracteres)`).join('\n')}` +
      (data.skipped?.length ? `\n\nPuladas: ${data.skipped.map(s => `${s.url} — ${s.reason}`).join('; ')}` : '')
  } else if (data?.hits) {
    text = data.hits.length
      ? `O agente receberia:\n${data.hits.map((h, i) => `${i + 1}. **${h.title}** (${h.source}): ${String(h.text).replace(/\s+/g, ' ').slice(0, 160)}…`).join('\n')}`
      : 'Nada encontrado para essa pergunta: falta um documento sobre isso.'
    if (data.errors?.length) text += `\n\nFontes com erro: ${data.errors.map(e => `${e.source}: ${e.error}`).join('; ')}`
  }
  yield* say(text, promptTokens)
}
