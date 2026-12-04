#!/usr/bin/env node
/**
 * Latency, model calls, tokens and cost of this platform on a fixed conversation.
 *
 *   node bench/run.mjs [--runs 3] [--url http://127.0.0.1:8787] [--site agentpress]
 *
 * Each run is a fresh conversation that walks the Clínica Sorriso script
 * (greeting → FAQ → prices → installments → booking → address → payment → urgency).
 * Per turn it records time to first token, total time, model calls and tokens
 * as the platform reports them. Cost is recomputed HERE from tokens with one price table.
 *
 * Writes bench/results/<timestamp>.json and prints a markdown table.
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []))
const RUNS = Number(args.runs ?? 3)
const URL_BASE = args.url ?? 'http://127.0.0.1:8787'
const SITE = args.site ?? 'agentpress'

// USD per 1M tokens. Keep equal to packages/core/src/runtime.js DEFAULT_PRICING and VERIFY against DeepSeek's price page.
const PRICE = { input: 0.28, cachedInput: 0.028, output: 0.42 }

const SCRIPT = [
  'oi',
  'quais convênios vocês aceitam?',
  'quanto custa um clareamento?',
  'e se eu parcelar um implante em 12x, quanto fica a parcela?',
  'quero agendar uma limpeza amanhã, quais horários tem?',
  'onde fica a unidade de Barão Geraldo?',
  'vocês aceitam pix?',
  'estou com dor de dente forte desde ontem',
]

async function readSSE(res, onEvent) {
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2)
      const ev = block.split('\n').find(l => l.startsWith('event:'))?.slice(6).trim()
      const data = block.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n')
      if (data) { try { onEvent(ev, JSON.parse(data)) } catch { /* ping */ } }
    }
  }
}

async function turn(conv, text) {
  const t0 = performance.now()
  let ttft
  let done
  const res = await fetch(`${URL_BASE}/press/v1/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ site: SITE, visitor: conv.id, text }) })
  if (!res.ok) throw new Error(`chat ${res.status}: ${await res.text()}`)
  await readSSE(res, (_ev, e) => {
    if (e.type === 'delta' && ttft === undefined) ttft = performance.now() - t0
    if (e.type === 'done') done = e
  })
  const total = performance.now() - t0
  const u = done?.usage ?? { llmCalls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0 }
  return { ttft: ttft ?? total, total, calls: u.llmCalls, input: u.inputTokens, cached: u.cachedTokens, output: u.outputTokens, agent: done?.agent, ok: done?.status !== 'error', reply: done?.reply }
}

const cost = r => (r.input * PRICE.input + r.cached * PRICE.cachedInput + r.output * PRICE.output) / 1e6

async function bench(name) {
  const rows = []
  for (let run = 0; run < RUNS; run++) {
    const conv = { id: `bench${randomUUID().replace(/-/g, '').slice(0, 20)}` }
    for (const [i, q] of SCRIPT.entries()) {
      try {
        const r = await turn(conv, q)
        rows.push({ run, turn: i, q, ...r, cost: cost(r) })
        process.stderr.write(`${name} run${run} t${i} ${Math.round(r.total)}ms calls=${r.calls} ${r.ok ? '' : 'FAIL'}\n`)
      } catch (e) {
        rows.push({ run, turn: i, q, ok: false, error: String(e.message ?? e), ttft: 0, total: 0, calls: 0, input: 0, cached: 0, output: 0, cost: 0 })
        process.stderr.write(`${name} run${run} t${i} ERROR ${e.message}\n`)
      }
    }
  }
  return rows
}

const median = xs => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0 }
const p90 = xs => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(s.length * 0.9) - 1)] : 0 }
const sum = xs => xs.reduce((a, b) => a + b, 0)

function summarize(rows) {
  const ok = rows.filter(r => r.ok)
  const n = ok.length || 1
  return {
    turns: rows.length, ok: ok.length,
    ttftMedianMs: median(ok.map(r => r.ttft)), totalMedianMs: median(ok.map(r => r.total)), totalP90Ms: p90(ok.map(r => r.total)),
    callsPerTurn: sum(ok.map(r => r.calls)) / n,
    inputPerTurn: sum(ok.map(r => r.input + r.cached)) / n, cachedShare: sum(ok.map(r => r.cached)) / Math.max(1, sum(ok.map(r => r.input + r.cached))),
    outputPerTurn: sum(ok.map(r => r.output)) / n,
    costPer1kTurnsUsd: (sum(ok.map(r => r.cost)) / n) * 1000,
    costPer1kTurnsNoCacheUsd: (sum(ok.map(r => ((r.input + r.cached) * PRICE.input + r.output * PRICE.output) / 1e6)) / n) * 1000,
  }
}

const rows = await bench('press')

const summary = summarize(rows)
mkdirSync('bench/results', { recursive: true })
const file = `bench/results/${new Date().toISOString().replace(/[:.]/g, '-')}.json`
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), runs: RUNS, site: SITE, price: PRICE, summary, rows }, null, 2))

const f = (v, d = 0) => Number(v).toLocaleString('pt-BR', { maximumFractionDigits: d, minimumFractionDigits: d })
const line = (label, fn) => `| ${label} | ${fn(summary)} |`
console.log(`\n| métrica (${RUNS} conversas × ${SCRIPT.length} turnos) | valor |`)
console.log('|---|---:|')
console.log(line('turnos ok', s => `${s.ok}/${s.turns}`))
console.log(line('1º token, mediana', s => `${f(s.ttftMedianMs / 1000, 2)} s`))
console.log(line('resposta completa, mediana', s => `${f(s.totalMedianMs / 1000, 2)} s`))
console.log(line('resposta completa, p90', s => `${f(s.totalP90Ms / 1000, 2)} s`))
console.log(line('chamadas de modelo por turno', s => f(s.callsPerTurn, 2)))
console.log(line('tokens de entrada por turno', s => f(s.inputPerTurn)))
console.log(line('… servidos do cache', s => `${f(s.cachedShare * 100)}%`))
console.log(line('tokens de saída por turno', s => f(s.outputPerTurn)))
console.log(line('custo por 1.000 turnos (com cache informado)', s => `US$ ${f(s.costPer1kTurnsUsd, 2)}`))
console.log(line('custo por 1.000 turnos (sem cache, mesma base)', s => `US$ ${f(s.costPer1kTurnsNoCacheUsd, 2)}`))
console.log(`\nresultado completo: ${file}`)
