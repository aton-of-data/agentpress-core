#!/usr/bin/env node
/**
 * Retrieval evals for a client's knowledge, with chunk-drift detection (retrieval-eval).
 * Runs against a live installation through the Studio API.
 *
 *   pnpm eval:retrieval label queries.txt > evals/<slug>.judgments.jsonl   # candidates to label
 *   pnpm eval:retrieval check evals/<slug>.judgments.jsonl --gate recall@5:0.8
 *   pnpm eval:retrieval check evals/<slug>.judgments.jsonl --fix            # re-anchor moved labels in place
 *   pnpm eval:retrieval check evals/<slug>.judgments.jsonl --drift-only     # CI: labels still match the corpus?
 *   pnpm eval:retrieval corpus > corpus.json                                # for `npx retrieval-eval drift`
 *   pnpm eval:retrieval check evals/<slug>.judgments.jsonl --blueprint blueprints/<slug>.yaml   # no server: drift only
 *
 * Flags: --site <slug> (default: the product's home)  --k 5  --gate <expr> (repeat)  --baseline <report.json>
 *        --save-baseline <file>  --max-drift 0  --sources a,b  --url http://127.0.0.1:8787  --token <admin token>
 * The token comes from --token, PRESS_ADMIN_TOKEN or data/admin-token.txt; it is never printed.
 * Exit 0 on PASS, 1 on FAIL or INDETERMINATE, 2 on a usage mistake.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PRODUCT } from '../packages/core/src/product.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const BOOL = new Set(['fix', 'drift-only'])
const opts = { gate: [] }
const pos = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (!a.startsWith('--')) { pos.push(a); continue }
  const [k, inline] = a.slice(2).split(/=(.*)/s)
  const v = BOOL.has(k) ? true : inline ?? argv[++i]
  if (v === undefined) usage(`--${k} precisa de um valor`)
  if (k === 'gate') opts.gate.push(v); else opts[k] = v
}
function usage(msg) {
  if (msg) console.error(msg)
  console.error('uso: pnpm eval:retrieval <label|check|corpus> [arquivo] [--site slug] [--k 5] [--gate recall@5:0.8] [--fix] [--drift-only]')
  process.exit(2)
}

for (const f of ['.env', '.env.local']) {
  const p = join(root, f)
  if (!existsSync(p)) continue
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
}
const BASE = String(opts.url ?? process.env.PRESS_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
const SITE = opts.site ?? PRODUCT.home
const tokenFile = resolve(root, process.env.PRESS_DATA_DIR ?? 'data', 'admin-token.txt')
const TOKEN = opts.token ?? process.env.PRESS_ADMIN_TOKEN ?? (existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : '')
const K = Number(opts.k ?? 5)
const sources = opts.sources ? String(opts.sources).split(',').map(s => s.trim()).filter(Boolean) : undefined

async function api(method, path, body) {
  const res = await fetch(`${BASE}/press/api/tenants/${encodeURIComponent(SITE)}${path}`, {
    method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-press-locale': 'en' }, body: body ? JSON.stringify(body) : undefined,
  }).catch(e => { console.error(`sem conexão com ${BASE} (${e.message}). Suba com: pnpm dev`); process.exit(1) })
  const text = await res.text()
  if (!res.ok) { console.error(`HTTP ${res.status}: ${text.slice(0, 400)}`); process.exit(1) }
  return JSON.parse(text)
}

const [cmd, file] = pos
if (!cmd) usage()

if (cmd === 'corpus') {
  process.stdout.write(JSON.stringify(await api('GET', '/knowledge/corpus'), null, 2) + '\n')
} else if (cmd === 'label') {
  if (!file) usage('informe o arquivo de perguntas: uma por linha, ou JSONL com { id, query, stratum }')
  const queries = readFileSync(file, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'))
    .map(l => (l.startsWith('{') ? JSON.parse(l) : { query: l }))
  const r = await api('POST', '/knowledge/retrieval/candidates', { queries, k: K, sources })
  process.stdout.write(r.jsonl)
  console.error(`${r.judgments.length} candidatos para ${queries.length} perguntas. Marque relevance (0 a 3) em cada linha; 0 = não relevante.`)
} else if (cmd === 'check') {
  if (!file) usage('informe o arquivo de rótulos (JSONL)')
  const baseline = opts.baseline ? JSON.parse(readFileSync(opts.baseline, 'utf8')) : undefined
  let r
  if (opts.blueprint) {
    // Offline: the corpus the blueprint's knowledge becomes, computed with the same chunker and ids.
    const { createRequire } = await import('node:module')
    const yaml = createRequire(join(root, 'packages/core/package.json'))('js-yaml')
    const { blueprintCorpus, checkRetrieval, readJudgments } = await import('../packages/core/src/retrieval.js')
    if (opts.gate.length) usage('--blueprint mede só o drift: os gates precisam do servidor')
    r = await checkRetrieval({ judgments: readJudgments(readFileSync(file, 'utf8')), corpus: blueprintCorpus(yaml.load(readFileSync(opts.blueprint, 'utf8'))), fix: opts.fix === true, maxDrift: Number(opts['max-drift'] ?? 0) })
  } else {
    r = await api('POST', '/knowledge/retrieval/check', {
      judgments: readFileSync(file, 'utf8'), k: K, gates: opts.gate, baseline, sources,
      fix: opts.fix === true, score: opts['drift-only'] !== true, maxDrift: Number(opts['max-drift'] ?? 0),
    })
  }
  const d = r.drift.before
  const total = d.valid + d.re_anchorable + d.merged + d.split + d.orphaned
  console.log(`\n  ${total} rótulos · ${opts.blueprint ?? SITE}`)
  console.log(`  ok ${String(d.valid).padStart(4)}  VALID          o trecho ainda existe`)
  console.log(`  !  ${String(d.re_anchorable).padStart(4)}  RE-ANCHORABLE  o texto mudou de id`)
  console.log(`  !  ${String(d.merged).padStart(4)}  MERGED         o texto entrou num trecho maior`)
  console.log(`  !  ${String(d.split).padStart(4)}  SPLIT          o texto agora cobre 2+ trechos: revisar`)
  console.log(`  x  ${String(d.orphaned).padStart(4)}  ORPHANED       o texto ou o documento sumiu: revisar`)
  if (opts.fix) {
    const { writeJudgments } = await import('../packages/core/src/retrieval.js')
    writeFileSync(file, writeJudgments(r.judgments))
    console.log(`\n  corrigidos ${r.reanchored} rótulo(s) em ${file}; ${r.needsReview.length} precisam de uma pessoa`)
  }
  if (r.report) {
    console.log('')
    for (const [name, m] of Object.entries(r.report.metrics)) console.log(`  ${name.padEnd(14)} ${m.value.toFixed(4)}`)
    for (const [s, v] of Object.entries(r.report.per_stratum ?? {})) console.log(`  · ${s.padEnd(16)} recall@${K} ${v.metrics[`recall@${K}`]?.value.toFixed(4) ?? '-'}  n=${v.n}`)
    for (const g of r.gates) console.log(`  ${g.status === 'PASS' ? 'ok' : 'x '} ${g.expression}${g.observed !== undefined ? ` (${g.observed.toFixed(4)})` : ''}`)
    const out = join(root, 'evals/results')
    mkdirSync(out, { recursive: true })
    const at = join(out, `retrieval-${SITE}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
    writeFileSync(at, JSON.stringify(r.report, null, 2) + '\n')
    if (opts['save-baseline']) writeFileSync(opts['save-baseline'], JSON.stringify(r.report, null, 2) + '\n')
    console.log(`\n  relatório em ${at}`)
  }
  for (const reason of r.reasons) console.log(`  - ${reason}`)
  console.log(`\n  ${r.status}\n`)
  process.exit(r.status === 'PASS' ? 0 : 1)
} else usage(`comando desconhecido: ${cmd}`)
