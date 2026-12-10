// `agentpress setup`: puts a project online on Vercel + Neon from the terminal, with no dashboard
// and no secret typed or pasted by the person.
//
//   1. Vercel CLI (68+; npx vercel@68 when the installed one is older) logged in
//   2. the folder linked to a Vercel project (created when it does not exist)
//   3. a Neon database through Vercel's Neon integration (DATABASE_URL lands in the project)
//   4. infra variables sent to the Vercel project (production, sensitive, value on stdin, never in argv):
//        PRESS_SECRET      random, only when absent (it seals the keys saved in Studio: never rotated here)
//        PRESS_SETUP_CODE  random, one-time code of the first-access link; kept while setup is not done,
//                          a new one with --new-code
//   5. with --deploy: `vercel deploy --prod`, then PRESS_PUBLIC_URL set to the production address
//
// The person then opens the first-access link, creates their admin account in Studio and pastes the
// provider's API key in "Modelos e provedores". Nothing secret is written to a local file.
// Run it again at any time: what is already set is kept.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { CliError, out, say, usageError } from './ui.mjs'

const REGIONS = ['gru1', 'iad1', 'cle1', 'pdx1', 'fra1', 'lhr1', 'sin1', 'syd1']
/** Oldest CLI whose flags this file uses (`--meta`, `--billing-plan`, `env add --environment`). */
const MIN_MAJOR = 68
/** Exact version npx runs when the global CLI is missing or older (a pinned version, not whatever 68.x is newest). */
const PINNED = '68.9.0'
/** How long the first-access link works (the server refuses it afterwards; --new-code makes another). */
const CODE_TTL_HOURS = 72

// the global `vercel` when it is new enough, else the same major from npm through npx (nothing to install by hand)
let VERCEL = null
const vercelCmd = () => {
  if (VERCEL) return VERCEL
  const r = spawnSync('vercel', ['--version'], { encoding: 'utf8' })
  const major = r.error ? 0 : Number(/(\d+)\.\d+\.\d+/.exec(r.stdout ?? '')?.[1] ?? 0)
  return VERCEL = major >= MIN_MAJOR ? ['vercel'] : ['npx', '--yes', `vercel@${PINNED}`]
}
/** Run the Vercel CLI. `inherit` shows its own output (login, Neon terms); otherwise stdout and stderr are captured separately. */
const vercel = (args, { input, inherit = false, cwd } = {}) => {
  const [bin, ...pre] = vercelCmd()
  const r = spawnSync(bin, [...pre, ...args], { cwd, input, encoding: 'utf8', stdio: inherit ? 'inherit' : ['pipe', 'pipe', 'pipe'], env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' } })
  if (r.error?.code === 'ENOENT') throw new CliError('Neither the Vercel CLI nor npx was found.', { hint: 'Install Node.js 22+, then: npm i -g vercel' })
  return { ok: r.status === 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}
const lastLine = (text) => text.trim().split('\n').filter(Boolean).pop() ?? ''
const json = (text) => { try { return JSON.parse(text) } catch { return null } }

/** Names of the variables already in the project's production environment (values of sensitive ones are never readable). */
function productionKeys(cwd) {
  const r = vercel(['env', 'ls', '--environment', 'production', '--json'], { cwd })
  const doc = r.ok ? json(r.stdout) : null
  if (!doc?.envs) throw new CliError('Could not list the project variables.', { hint: lastLine(r.stderr) || 'Run: vercel env ls --environment production' })
  return new Set(doc.envs.map((e) => e.key))
}

/** Set one production variable: sensitive, value on stdin. Never prints or logs the value. */
function setEnv(cwd, name, value, { sensitive = true } = {}) {
  const r = vercel(['env', 'add', name, '--environment', 'production', '--force', ...(sensitive ? ['--sensitive'] : []), '--yes'], { input: value, cwd })
  if (!r.ok) throw new CliError(`Could not send ${name} to Vercel.`, { hint: lastLine(r.stderr) })
}

/**
 * The address people open: the project's production alias (its `<name>.vercel.app` or a custom domain), or null.
 * `vercel project inspect` does not print it, so: the project list (matched by project id), then the aliases of
 * the deployment that was just made (`vercel inspect <url> --json`).
 */
export function productionUrl(cwd, deployed) {
  const id = json(readFileSync(join(cwd, '.vercel/project.json'), 'utf8'))?.projectId
  const list = json(vercel(['project', 'ls', '--json'], { cwd }).stdout)?.projects ?? []
  const listed = list.find((p) => p.id === id)?.latestProductionUrl
  if (typeof listed === 'string' && /^https:\/\//.test(listed)) return listed.replace(/\/+$/, '')
  if (deployed) {
    const alias = json(vercel(['inspect', deployed, '--json'], { cwd }).stdout)?.aliases?.find((a) => /^[a-z0-9.-]+$/i.test(a))
    if (alias) return `https://${alias}`
  }
  return null
}

/** The deployment URL `vercel deploy` prints on stdout (a bare host or a URL; JSON when the CLI runs in agent mode). */
export function deploymentUrl(stdout) {
  const doc = json(stdout.trim())
  const line = doc?.url ?? doc?.deployment?.url ?? stdout.trim().split('\n').reverse().find((l) => /\.vercel\.app\b/.test(l)) ?? ''
  // a whole word that is exactly a vercel.app host (so `x.vercel.app.evil.com` never matches)
  const m = String(line).split(/\s+/).map((w) => /^(?:https?:\/\/)?([a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.vercel\.app)\/?$/i.exec(w)).find(Boolean)
  return m ? `https://${m[1]}` : null
}

/** Does the running site still wait for its first admin? null when it cannot be asked. */
async function needsAdmin(url) {
  try {
    const res = await fetch(`${url}/press/v1/auth/first-access`, { signal: AbortSignal.timeout(15_000) })
    return res.ok ? (await res.json()).needsAdmin === true : null
  } catch { return null }
}

export async function setupCmd({ values, root }) {
  const step = (n, text) => say(`\n${out.bold(`${n}/5`)} ${text}`)
  const name = (values.name ?? basename(root)).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  const region = values.region ?? 'gru1'
  if (!REGIONS.includes(region)) throw usageError(`Unknown region ${region}.`, `One of: ${REGIONS.join(', ')} (gru1 = São Paulo)`)

  step(1, 'Vercel CLI')
  if (!vercel(['whoami']).ok) {
    if (!process.stdin.isTTY) throw new CliError('Not logged in to Vercel.', { hint: 'Run `vercel login` once in a terminal (it confirms in the browser), then run agentpress setup again.' })
    say('Log in to Vercel (it opens a confirmation in the browser):')
    if (!vercel(['login'], { inherit: true }).ok) throw new CliError('Vercel login did not finish.')
  }
  say(`  ${out.green('ok')} logged in as ${lastLine(vercel(['whoami']).stdout)}`)

  step(2, `Vercel project "${name}"`)
  if (!existsSync(join(root, '.vercel/project.json'))) {
    if (!vercel(['link', '--yes', '--project', name], { cwd: root }).ok) {
      // a project that does not exist yet is created first, then linked
      if (!vercel(['project', 'add', name], { cwd: root }).ok || !vercel(['link', '--yes', '--project', name], { cwd: root }).ok) {
        throw new CliError('Could not link the folder to a Vercel project.', { hint: `Try: vercel link --project ${name}` })
      }
    }
  }
  say(`  ${out.green('ok')} linked`)

  step(3, `Neon database (region ${region})`)
  const have = productionKeys(root)
  if (!have.has('DATABASE_URL')) {
    const r = vercel(['integration', 'add', 'neon', '--name', `${name}-db`, '--billing-plan', 'free_v3', '--meta', `region=${region}`, '--meta', 'auth=false', '--no-env-pull'], { inherit: true, cwd: root })
    if (!r.ok) throw new CliError('Could not create the Neon database.', { hint: 'If Vercel asked to accept the Neon terms, accept them and run agentpress setup again.' })
    if (!productionKeys(root).has('DATABASE_URL')) throw new CliError('The Neon database exists but its address did not reach the project.', { hint: 'Run: vercel integration list   then agentpress setup again' })
  }
  say(`  ${out.green('ok')} DATABASE_URL`)

  step(4, 'Project variables (generated here, sent to Vercel; never shown, never written to a file)')
  if (have.has('PRESS_SECRET')) say(`  ${out.green('ok')} PRESS_SECRET already set (kept: it protects the keys saved in Studio)`)
  else { setEnv(root, 'PRESS_SECRET', randomBytes(32).toString('hex')); say(`  ${out.green('ok')} PRESS_SECRET`) }

  let prodUrl = productionUrl(root)
  let code = null
  // The code is only made when this run deploys and can print the link: Vercel never shows it again.
  if (values.deploy && (values['new-code'] || !have.has('PRESS_SETUP_CODE'))) code = `${randomBytes(24).toString('base64url')}.${Math.floor(Date.now() / 1000) + CODE_TTL_HOURS * 3600}`
  else if (!values.deploy) say('  (the first-access code is made by agentpress setup --deploy, which prints the link)')
  else if (prodUrl && await needsAdmin(prodUrl) === false) say(`  ${out.green('ok')} first access already done: no setup code needed`)
  if (code) { setEnv(root, 'PRESS_SETUP_CODE', code); say(`  ${out.green('ok')} PRESS_SETUP_CODE (works once)`) }
  if (prodUrl && !have.has('PRESS_PUBLIC_URL')) { setEnv(root, 'PRESS_PUBLIC_URL', prodUrl, { sensitive: false }); have.add('PRESS_PUBLIC_URL'); say(`  ${out.green('ok')} PRESS_PUBLIC_URL ${prodUrl}`) }

  step(5, values.deploy ? 'Deploy' : 'Deploy (skipped: run agentpress setup --deploy, or vercel deploy --prod)')
  if (!values.deploy) {
    say(`\nThe variables are ready. Next: ${out.bold('agentpress setup --deploy')}`)
    return 0
  }
  const deploy = () => {
    const r = vercel(['deploy', '--prod', '--yes'], { cwd: root })
    if (!r.ok) throw new CliError('The deploy failed.', { hint: `${lastLine(r.stderr)}  (vercel inspect --logs <url> shows the build log)` })
    return deploymentUrl(r.stdout)
  }
  say('  building and publishing (a few minutes)…')
  const deployed = deploy()
  prodUrl = productionUrl(root, deployed)
  if (!prodUrl) throw new CliError('Deployed, but the production address could not be found.', { hint: `The deployment is at ${deployed ?? '(unknown)'}. Run agentpress setup --deploy again in a minute.` })
  if (!prodUrl) throw new CliError('Deployed, but the address could not be read.', { hint: 'See it with: vercel project ls   then set PRESS_PUBLIC_URL (vercel env add PRESS_PUBLIC_URL --environment production) and deploy again.' })
  if (!have.has('PRESS_PUBLIC_URL')) {
    setEnv(root, 'PRESS_PUBLIC_URL', prodUrl, { sensitive: false })
    say(`  ${out.green('ok')} PRESS_PUBLIC_URL ${prodUrl}; publishing once more so it takes effect`)
    deploy()
  }

  say(`\n${out.green('Online:')} ${prodUrl}\n  Studio: ${prodUrl}/press/studio/   Health: ${prodUrl}/press/health`)
  if (code) say(`\nFirst access (open it in the browser; it works once, within ${CODE_TTL_HOURS} hours):\n  ${prodUrl}/press/studio/#/primeiro-acesso?codigo=${code}`)
  else if (await needsAdmin(prodUrl)) say('\nThe admin account is not created yet and the setup code cannot be read back (Vercel hides it).\n  Run agentpress setup --new-code --deploy to get a new first-access link.')
  say('\nPróximo passo: crie sua conta e cole a chave da API em Modelos e provedores')
  return 0
}
