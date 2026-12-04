#!/usr/bin/env node
/**
 * Run an eval suite (YAML) against a live installation over its public chat API.
 *
 *   pnpm eval [suite.yaml]                      # default evals/<home>.evals.yaml, local server
 *   pnpm eval --judge                           # + LLM rubric (OPENROUTER_API_KEY, DEEPSEEK_API_KEY or EVAL_JUDGE_*)
 *   pnpm eval --only seguranca                  # a category, or a scenario id prefix (s01, v0)
 *   pnpm eval --url https://seu-dominio         # production: side-effect scenarios skipped
 *   pnpm eval --repeat 3                        # each scenario 3x (consistency)
 *   pnpm eval:generate blueprints/x.yaml        # print a starting suite for a blueprint
 *
 * Flags: --site <slug>  --allow-side-effects  --concurrency 2  --gap-ms 3300
 * Exit 1 when a gate in the suite fails. Writes evals/results/<timestamp>.{json,md}.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { PRODUCT } from '../packages/core/src/product.js'
import { dumpEvalSuite, generateEvalSuite, httpJudge, parseEvalSuite, reportMarkdown, runEvalSuite } from '../packages/core/src/evals.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// js-yaml is a dependency of agentpress-platform, not of the workspace root.
const yaml = createRequire(join(root, 'packages/core/package.json'))('js-yaml')
const argv = process.argv.slice(2)
const flag = n => argv.includes(`--${n}`)
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d }
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && !['--judge', '--allow-side-effects'].includes(argv[i - 1])))

// ── generate ────────────────────────────────────────────────────────────────
if (argv[0] === 'generate') {
  const file = positional[1]
  if (!file) { console.error('uso: pnpm eval:generate <blueprint.yaml>'); process.exit(2) }
  const bp = yaml.load(readFileSync(file, 'utf8'))
  const ids = readdirSync(join(root, 'plugins')).filter(d => !d.startsWith('_') && existsSync(join(root, 'plugins', d, 'index.js')))
  const plugins = await Promise.all(ids.map(async d => (await import(`../plugins/${d}/index.js`)).default.pressPlugin))
  process.stdout.write(dumpEvalSuite(generateEvalSuite(bp.spec ?? {}, { slug: bp.slug, docs: bp.knowledge ?? [], plugins })))
  process.exit(0)
}

// Keys live in .env; never printed.
for (const f of ['.env', '.env.local']) {
  const p = join(root, f)
  if (!existsSync(p)) continue
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
}

const file = positional[0] ?? join(root, `evals/${PRODUCT.home}.evals.yaml`)
const { suite, problems } = parseEvalSuite(readFileSync(file, 'utf8'))
if (problems.length) { console.error(`suíte inválida (${file}):\n- ${problems.join('\n- ')}`); process.exit(2) }

const BASE = opt('url', process.env.PRESS_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
const SITE = opt('site', suite.site ?? PRODUCT.home)
const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(BASE)
const GAP = Number(opt('gap-ms', 3300)) // the public chat allows 20 msgs/min/IP by default

let nextSlot = 0
async function paced() {
  const now = Date.now()
  const at = Math.max(now, nextSlot)
  nextSlot = at + GAP
  if (at > now) await new Promise(r => setTimeout(r, at - now))
}

async function send(visitor, text, skill) {
  await paced()
  const t0 = Date.now()
  const res = await fetch(`${BASE}/press/v1/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ site: SITE, visitor, text, ...(skill ? { skill } : {}) }),
  })
  if (!res.ok) return { error: `HTTP ${res.status} ${(await res.text()).slice(0, 200)}`, text: '', tools: [] }
  const events = []
  for (const block of (await res.text()).split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n')
    if (data) { try { events.push(JSON.parse(data)) } catch { /* ping */ } }
  }
  // A conversation already with a human attendant: the bot stays silent on purpose.
  if (events.some(e => e.type === 'handoff-active')) return { text: '', tools: [], status: 'human', usage: {}, ms: Date.now() - t0, error: 'conversa já está com um atendente humano (o bot não responde)' }
  const done = events.find(e => e.type === 'done') ?? {}
  return {
    text: String(done.reply ?? '').trim(), tools: events.filter(e => e.type === 'tool').map(e => e.name),
    agent: done.agent, route: done.route, status: done.status, usage: done.usage ?? {}, ms: done.latencyMs ?? Date.now() - t0,
  }
}

function judgeFromEnv() {
  const e = process.env
  if (e.EVAL_JUDGE_URL) return httpJudge({ url: e.EVAL_JUDGE_URL, key: e.EVAL_JUDGE_KEY, model: e.EVAL_JUDGE_MODEL })
  if (e.OPENROUTER_API_KEY) return httpJudge({ url: `${(e.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, '')}/chat/completions`, key: e.OPENROUTER_API_KEY, model: e.EVAL_JUDGE_MODEL || 'anthropic/claude-haiku-5.5' })
  if (e.DEEPSEEK_API_KEY) return httpJudge({ url: 'https://api.deepseek.com/chat/completions', key: e.DEEPSEEK_API_KEY, model: e.EVAL_JUDGE_MODEL || 'deepseek-chat' })
  console.error('--judge sem chave (OPENROUTER_API_KEY, DEEPSEEK_API_KEY ou EVAL_JUDGE_URL/KEY/MODEL): rodando sem juiz')
  return undefined
}

const opts = {
  send, newConversation: () => `eval-${randomBytes(12).toString('base64url')}`,
  judge: flag('judge') ? judgeFromEnv() : undefined,
  only: opt('only'), sideEffects: LOCAL || flag('allow-side-effects'),
  repeat: Number(opt('repeat', 1)), concurrency: Number(opt('concurrency', 2)),
  onScenario: r => {
    console.log(`${r.pass ? '✓' : '✗'} ${(r.run > 1 ? `${r.id}#${r.run}` : r.id).padEnd(36)} ${r.turns.map(t => `${t.agent ?? '-'}:${t.usage.llmCalls ?? 0}c/${t.usage.outputTokens ?? 0}o/${t.ms ?? 0}ms`).join('  ')}`)
    if (!r.pass) for (const t of r.turns) if (t.fails.length) console.log(`    turno ${t.i + 1}: ${t.fails.join('; ')}\n      ↳ ${t.reply.replace(/\s+/g, ' ').slice(0, 240)}`)
  },
}
// A server that just booted is still seeding: wait for it instead of failing every scenario with 404.
for (let i = 0; i < 60; i++) {
  const h = await fetch(`${BASE}/press/health`).then(r => r.json()).catch(() => undefined)
  if (h?.ready !== false && h) break
  if (i === 0) console.log('aguardando o servidor ficar pronto…')
  await new Promise(r => setTimeout(r, 1000))
}
console.log(`${suite.name} → ${BASE} (site ${SITE})${opts.judge ? ' · juiz ligado' : ''}\n`)
const report = await runEvalSuite(suite, opts)

const outDir = join(root, 'evals/results')
mkdirSync(outDir, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
writeFileSync(join(outDir, `${stamp}.json`), JSON.stringify({ base: BASE, site: SITE, ...report }, null, 2))
writeFileSync(join(outDir, `${stamp}.md`), reportMarkdown(report, { target: `${BASE} · ${SITE}` }))
const t = report.totals
console.log(`\n${report.gates.map(g => `${g.ok ? '✅' : '❌'} ${g.label}`).join('\n')}`)
if (report.skipped.length) console.log(`puladas (efeito colateral): ${report.skipped.join(', ')}`)
console.log(`custo $${t.costUsd.toFixed(4)} · ${t.llmCalls} chamadas · média ${t.avgInputTokens.toFixed(0)} in/${t.avgOutputTokens.toFixed(0)} out · cache ${(t.cacheHitRate * 100).toFixed(0)}% · p50 ${t.latencyP50}ms${t.judgeAvg !== null ? ` · juiz ${t.judgeAvg.toFixed(2)}/5` : ''}`)
console.log(`relatório: evals/results/${stamp}.md`)
process.exit(report.ok ? 0 : 1)
