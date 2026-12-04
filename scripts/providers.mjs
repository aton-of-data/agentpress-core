#!/usr/bin/env node
// Which AI providers are on (key set), which models they serve, what the tiers resolve to.
//   pnpm providers          table
//   pnpm providers --json   also print the generated llm-pi-ai config
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(root)
if (existsSync('.env')) process.loadEnvFile('.env')
const { loadCatalog, piAiProviders } = createRequire(join(root, 'packages/core/package.json'))('./src/providers.cjs')
const catalog = loadCatalog()
console.log(`providers from ${catalog.file}\n`)
for (const p of catalog.providers) {
  console.log(`${p.available ? '●' : '○'} ${p.id.padEnd(12)} ${p.label}${p.available ? '' : `  (set ${p.apiKeyEnv} in .env)`}`)
  for (const m of p.models) console.log(`    ${m.id.padEnd(24)} → ${m.route}/${m.model}   $${m.price.input} in / $${m.price.output} out per 1M`)
}
console.log(`\ntiers: econômico=${catalog.tiers.small ?? '—'}  avançado=${catalog.tiers.large ?? '—'}`)
if (process.argv.includes('--json')) console.log(JSON.stringify(piAiProviders(), null, 2))
