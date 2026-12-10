// `agentpress setup`: the one command that puts an AgentPress project online on Vercel + Neon,
// with no dashboard and no secret typed or pasted by the person. Run from an empty folder it
// creates the project first, so the whole install is:   npx agentpress-core setup
//
//   1. the project: created here (the same generator and defaults as `agentpress new`, no question
//      asked; language pt-BR when the system speaks Portuguese, else en; no starter client, so Studio
//      opens on an empty client list) unless this is one already
//   2. Vercel CLI (68+; npx vercel@68.9.0 when the installed one is older) logged in
//   3. the folder linked to a Vercel project (created when it does not exist)
//   4. a Neon database through Vercel's Neon integration (DATABASE_URL lands in the project)
//   5. infra variables sent to the Vercel project (production, sensitive, value on stdin, never in argv):
//        PRESS_SECRET      random, only when absent (it seals the keys saved in Studio: never rotated here)
//        PRESS_SETUP_CODE  random, one-time code of the first-access link, valid 72 hours; a new one on
//                          each run that publishes while nobody has created the admin account yet
//   6. `vercel deploy --prod` (the default; --no-deploy skips it), then PRESS_PUBLIC_URL set to the
//      production address (the project's own, never a per-deployment URL)
//
// It ends with the first-access link only: the person opens it, creates their admin account in
// Studio and pastes the AI provider's key in "Modelos e provedores". Nothing secret is written to
// a local file. Run it again at any time: what is already done is kept, and nothing is redeployed
// when nothing changed (--deploy forces a deploy).
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pnpmInstall, scaffold, slugFrom, systemLanguage } from './new.mjs'
import { isProject } from './project.mjs'
import { CliError, out, say, usageError } from './ui.mjs'

const REGIONS = ['gru1', 'iad1', 'cle1', 'pdx1', 'fra1', 'lhr1', 'sin1', 'syd1']
/** Oldest CLI whose flags this file uses (`--meta`, `--billing-plan`, `env add --environment`). */
const MIN_MAJOR = 68
/** Exact version npx runs when the global CLI is missing or older (a pinned version, not whatever 68.x is newest). */
const PINNED = '68.9.0'
/** How long the first-access link works (the server refuses it afterwards; --new-code makes another). */
const CODE_TTL_HOURS = 72
/** Folder the project goes into when the command runs in a folder that is neither empty nor a project. */
const DEFAULT_FOLDER = 'agentpress'

// What the person reads, in plain words: Portuguese when the system speaks it, else English.
// Every error is one sentence that says what to do; Vercel's own words follow as a detail line.
const MESSAGES = {
  'pt-BR': {
    errorLabel: 'erro:', detail: 'detalhe',
    stepProject: 'Projeto', stepAccount: 'Conta na Vercel', stepLink: (n) => `Projeto na Vercel "${n}"`, stepDb: (r) => `Banco de dados (Neon, região ${r})`,
    stepKeys: 'Chaves do projeto (criadas aqui e guardadas na Vercel; nunca aparecem na tela)', stepDeploy: 'Publicação',
    creating: (dir) => `criando o projeto em ${dir}…`, created: (lang) => `projeto criado em ${lang} (nome, marca e idioma do assistente mudam depois no Studio)`,
    existing: (dir) => `o projeto já existe em ${dir}`, loginOpen: 'abrindo a Vercel no navegador: confirme o acesso lá', loggedIn: (who) => `conectado como ${who}`,
    linked: 'ligado', dbReady: 'pronto', secretKept: 'PRESS_SECRET já existe (mantida: ela protege as chaves salvas no Studio)', secretSet: 'PRESS_SECRET criada',
    codeSet: `código de primeiro acesso criado (vale uma vez, por ${CODE_TTL_HOURS} horas)`, publicUrl: (u) => `endereço público ${u}`, adminDone: 'a conta de administrador já existe: nenhum código novo',
    noCodeYet: 'o código de primeiro acesso é criado quando o comando publica', publishing: 'publicando (leva alguns minutos)…', republishing: 'publicando de novo para o endereço valer…',
    upToDate: 'já está no ar e nada mudou', skipped: 'pulada (--no-deploy)',
    readyNoDeploy: 'Tudo pronto, falta publicar. Para publicar, rode de novo sem --no-deploy.',
    finalLink: 'Abra o link, crie sua conta e cole a chave da IA em Modelos e provedores.', finalDone: 'Abra o link e entre com a sua conta.',
    errBadName: (n) => `O nome "${n}" não serve para o projeto: use letras minúsculas, números e hífen.`,
    errFolderTaken: (dir) => `A pasta ${dir} já existe e não é um projeto AgentPress: rode o comando numa pasta vazia.`,
    errNoNpx: 'Não encontrei o Node.js com npx: instale o Node.js 22 ou mais novo (nodejs.org) e rode o comando de novo.',
    errNotLoggedIn: (cmd) => `Você não está conectado à Vercel: rode \`${cmd} login\` num terminal, confirme no navegador e rode este comando de novo.`,
    errLoginFailed: 'O login na Vercel não terminou: rode este comando de novo e confirme o acesso no navegador.',
    errLink: (n) => `Não consegui criar o projeto "${n}" na Vercel: rode o comando de novo ou escolha outro nome com --name.`,
    errListEnv: 'Não consegui ler as configurações do projeto na Vercel: confira a internet e rode o comando de novo.',
    errSetEnv: (n) => `Não consegui guardar ${n} na Vercel: confira a internet e rode o comando de novo.`,
    errDb: 'Não consegui criar o banco de dados Neon: se a Vercel pediu para aceitar os termos da Neon, aceite e rode o comando de novo.',
    errDbUrl: 'O banco Neon foi criado mas ainda não chegou ao projeto: espere um minuto e rode o comando de novo.',
    errDeploy: 'A publicação falhou: rode o comando de novo e, se falhar outra vez, mande o detalhe abaixo para o suporte.',
    errProdUrl: 'Publicado, mas ainda não achei o endereço do site: espere um minuto e rode o comando de novo.',
    errBothDeployFlags: 'Use --deploy ou --no-deploy, não os dois.',
  },
  en: {
    errorLabel: 'error:', detail: 'detail',
    stepProject: 'Project', stepAccount: 'Vercel account', stepLink: (n) => `Vercel project "${n}"`, stepDb: (r) => `Database (Neon, region ${r})`,
    stepKeys: 'Project keys (made here and stored in Vercel; never shown)', stepDeploy: 'Publishing',
    creating: (dir) => `creating the project in ${dir}…`, created: (lang) => `project created in ${lang} (the assistant's name, brand and language change later in Studio)`,
    existing: (dir) => `the project already exists in ${dir}`, loginOpen: 'opening Vercel in the browser: confirm the access there', loggedIn: (who) => `logged in as ${who}`,
    linked: 'linked', dbReady: 'ready', secretKept: 'PRESS_SECRET already set (kept: it protects the keys saved in Studio)', secretSet: 'PRESS_SECRET created',
    codeSet: `first-access code created (works once, within ${CODE_TTL_HOURS} hours)`, publicUrl: (u) => `public address ${u}`, adminDone: 'the admin account already exists: no new code',
    noCodeYet: 'the first-access code is made when the command publishes', publishing: 'publishing (a few minutes)…', republishing: 'publishing once more so the address takes effect…',
    upToDate: 'already online and nothing changed', skipped: 'skipped (--no-deploy)',
    readyNoDeploy: 'All set except publishing. To publish, run it again without --no-deploy.',
    finalLink: 'Open the link, create your account and paste the AI key in Models and providers.', finalDone: 'Open the link and sign in with your account.',
    errBadName: (n) => `"${n}" cannot name the project: use lowercase letters, digits and hyphens.`,
    errFolderTaken: (dir) => `The folder ${dir} already exists and is not an AgentPress project: run the command in an empty folder.`,
    errNoNpx: 'Node.js with npx was not found: install Node.js 22 or newer (nodejs.org) and run the command again.',
    errNotLoggedIn: (cmd) => `You are not logged in to Vercel: run \`${cmd} login\` in a terminal, confirm in the browser and run this command again.`,
    errLoginFailed: 'The Vercel login did not finish: run this command again and confirm the access in the browser.',
    errLink: (n) => `Could not create the Vercel project "${n}": run the command again or pick another name with --name.`,
    errListEnv: 'Could not read the project settings on Vercel: check the internet connection and run the command again.',
    errSetEnv: (n) => `Could not store ${n} on Vercel: check the internet connection and run the command again.`,
    errDb: 'Could not create the Neon database: if Vercel asked you to accept the Neon terms, accept them and run the command again.',
    errDbUrl: 'The Neon database was created but has not reached the project yet: wait a minute and run the command again.',
    errDeploy: 'Publishing failed: run the command again and, if it fails again, send the detail below to support.',
    errProdUrl: 'Published, but the site address could not be found yet: wait a minute and run the command again.',
    errBothDeployFlags: 'Use --deploy or --no-deploy, not both.',
  },
}
let M = MESSAGES.en
/** A setup error: one sentence saying what to do, then Vercel's last line (if any) as the detail. */
const fail = (message, detail) => new CliError(message, { hint: detail ? out.dim(`${M.detail}: ${detail}`) : undefined, label: M.errorLabel })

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
  if (r.error?.code === 'ENOENT') throw fail(M.errNoNpx)
  return { ok: r.status === 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}
const lastLine = (text) => text.trim().split('\n').filter(Boolean).pop() ?? ''
const json = (text) => { try { return JSON.parse(text) } catch { return null } }

/** Names of the variables already in the project's production environment (values of sensitive ones are never readable). */
function productionKeys(cwd) {
  const r = vercel(['env', 'ls', '--environment', 'production', '--json'], { cwd })
  const doc = r.ok ? json(r.stdout) : null
  if (!doc?.envs) throw fail(M.errListEnv, lastLine(r.stderr))
  return new Set(doc.envs.map((e) => e.key))
}

/** Set one production variable: sensitive, value on stdin. Never prints or logs the value. */
function setEnv(cwd, name, value, { sensitive = true } = {}) {
  const r = vercel(['env', 'add', name, '--environment', 'production', '--force', ...(sensitive ? ['--sensitive'] : []), '--yes'], { input: value, cwd })
  if (!r.ok) throw fail(M.errSetEnv(name), lastLine(r.stderr))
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

/**
 * The project this run works on: the one at or above the current folder; else one made here (an
 * empty folder) or in ./agentpress (any other folder), found again on the next run.
 */
async function ensureProject({ values, root, step }) {
  step(M.stepProject)
  const cwd = process.cwd()
  const empty = readdirSync(cwd).length === 0
  const slug = slugFrom(values.name ?? (empty ? basename(cwd) : DEFAULT_FOLDER))
  if (!root && values.name !== undefined && !/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) throw fail(M.errBadName(values.name))
  const dir = root ?? (empty ? cwd : join(cwd, slug))
  if (root || isProject(dir)) { say(`  ${out.green('ok')} ${M.existing(dir)}`); return dir }
  if (existsSync(dir) && readdirSync(dir).length) throw fail(M.errFolderTaken(dir))
  say(`  ${M.creating(dir)}`)
  const language = systemLanguage()
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  // No starter client: every client is created in Studio, so the free edition's 3 clients are all the person's.
  await scaffold({ dir, slug: /^[a-z0-9][a-z0-9-]{1,40}$/.test(slug) ? slug : DEFAULT_FOLDER, language, starter: false, timezone: /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(tz ?? '') ? tz : undefined })
  // Like `agentpress new`: pnpm brings the lockfile in line with the project (Vercel installs with
  // --frozen-lockfile). Only the lockfile: Vercel builds remotely, so no node_modules is needed here.
  pnpmInstall(dir, { lockfileOnly: true, quiet: true })
  say(`  ${out.green('ok')} ${M.created(language)}`)
  return dir
}

export async function setupCmd({ values, root: found }) {
  M = MESSAGES[systemLanguage()] ?? MESSAGES.en
  if (values.deploy && values['no-deploy']) throw usageError(M.errBothDeployFlags)
  const deploy = !values['no-deploy']
  const region = values.region ?? 'gru1'
  if (!REGIONS.includes(region)) throw usageError(`Unknown region ${region}.`, `One of: ${REGIONS.join(', ')} (gru1 = São Paulo)`)
  let n = 0
  const step = (text) => say(`\n${out.bold(`${++n}/6`)} ${text}`)
  const ok = (text) => say(`  ${out.green('ok')} ${text}`)

  const root = await ensureProject({ values, root: found, step })
  const name = (values.name ?? basename(root)).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || DEFAULT_FOLDER

  step(M.stepAccount)
  if (!vercel(['whoami']).ok) {
    if (!process.stdin.isTTY) throw fail(M.errNotLoggedIn(vercelCmd().join(' ')))
    say(`  ${M.loginOpen}`)
    if (!vercel(['login'], { inherit: true }).ok) throw fail(M.errLoginFailed)
  }
  ok(M.loggedIn(lastLine(vercel(['whoami']).stdout)))

  step(M.stepLink(name))
  if (!existsSync(join(root, '.vercel/project.json'))) {
    if (!vercel(['link', '--yes', '--project', name], { cwd: root }).ok) {
      // a project that does not exist yet is created first, then linked
      const add = vercel(['project', 'add', name], { cwd: root })
      const link = add.ok ? vercel(['link', '--yes', '--project', name], { cwd: root }) : add
      if (!link.ok) throw fail(M.errLink(name), lastLine(link.stderr))
    }
  }
  ok(M.linked)

  step(M.stepDb(region))
  const have = productionKeys(root)
  if (!have.has('DATABASE_URL')) {
    const r = vercel(['integration', 'add', 'neon', '--name', `${name}-db`, '--billing-plan', 'free_v3', '--meta', `region=${region}`, '--meta', 'auth=false', '--no-env-pull'], { inherit: true, cwd: root })
    if (!r.ok) throw fail(M.errDb)
    if (!productionKeys(root).has('DATABASE_URL')) throw fail(M.errDbUrl)
  }
  ok(M.dbReady)

  step(M.stepKeys)
  let changed = false
  if (have.has('PRESS_SECRET')) ok(M.secretKept)
  else { setEnv(root, 'PRESS_SECRET', randomBytes(32).toString('hex')); changed = true; ok(M.secretSet) }

  let prodUrl = productionUrl(root)
  const admin = prodUrl ? await needsAdmin(prodUrl) : null
  // Vercel never shows a sensitive value again, so a run that publishes makes a new code (the old one
  // stops working) whenever the admin account may not exist yet, and prints its link at the end.
  let code = null
  if (deploy && (values['new-code'] || admin !== false)) code = `${randomBytes(24).toString('base64url')}.${Math.floor(Date.now() / 1000) + CODE_TTL_HOURS * 3600}`
  else if (!deploy) say(`  ${out.dim(M.noCodeYet)}`)
  else ok(M.adminDone)
  if (code) { setEnv(root, 'PRESS_SETUP_CODE', code); changed = true; ok(M.codeSet) }
  if (prodUrl && !have.has('PRESS_PUBLIC_URL')) { setEnv(root, 'PRESS_PUBLIC_URL', prodUrl, { sensitive: false }); have.add('PRESS_PUBLIC_URL'); changed = true; ok(M.publicUrl(prodUrl)) }

  step(M.stepDeploy)
  if (!deploy) { say(`  ${out.dim(M.skipped)}\n\n${M.readyNoDeploy}`); return 0 }
  const publish = () => {
    const r = vercel(['deploy', '--prod', '--yes'], { cwd: root })
    if (!r.ok) throw fail(M.errDeploy, lastLine(r.stderr))
    return deploymentUrl(r.stdout)
  }
  if (values.deploy || !prodUrl || changed) {
    say(`  ${M.publishing}`)
    const deployed = publish()
    prodUrl = productionUrl(root, deployed)
    if (!prodUrl) throw fail(M.errProdUrl, deployed ?? undefined)
    if (!have.has('PRESS_PUBLIC_URL')) {
      setEnv(root, 'PRESS_PUBLIC_URL', prodUrl, { sensitive: false })
      ok(M.publicUrl(prodUrl))
      say(`  ${M.republishing}`)
      publish()
    }
    ok(prodUrl)
  } else ok(M.upToDate)

  // The end: only the link and what to do with it.
  if (code) say(`\n${prodUrl}/press/studio/#/primeiro-acesso?codigo=${code}\n\n${M.finalLink}`)
  else say(`\n${prodUrl}/press/studio/\n\n${M.finalDone}`)
  return 0
}
