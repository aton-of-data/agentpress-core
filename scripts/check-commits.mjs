#!/usr/bin/env node
// Checks the commits of a pull request against CONTRIBUTING.md#commits:
//
//   node scripts/check-commits.mjs <base-sha> <head-sha>
//   node scripts/check-commits.mjs --message "<title and body>"     (one message, e.g. a PR title)
//
// Every commit in base..head (merge commits skipped) needs a Conventional Commits title in English
// of at most 72 characters, and no Co-authored-by trailer. No dependencies; git is run without a shell.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert']
const TITLE = new RegExp(`^(${TYPES.join('|')})(\\([a-z0-9][a-z0-9._/-]*\\))?(!)?: \\S.*$`)
export const MAX_TITLE = 72
const CO_AUTHOR = /^\s*co-authored-by\s*:/im

/**
 * Problems of one commit message. Empty means it is acceptable.
 * @param {string} message the full message: title, blank line, body and trailers
 * @returns {string[]}
 */
export function messageProblems(message) {
  const [title = '', ...rest] = String(message ?? '').replace(/\r\n?/g, '\n').split('\n')
  const body = rest.join('\n')
  const out = []
  if (/^(fixup|squash|amend)!/.test(title)) out.push('fixup, squash and amend commits must be squashed before merging')
  else if (!TITLE.test(title)) out.push(`title is not "type(scope): subject" with a type from ${TYPES.join(', ')}`)
  else if (/\.\s*$/.test(title)) out.push('title must not end with a period')
  if (title.length > MAX_TITLE) out.push(`title is ${title.length} characters; the limit is ${MAX_TITLE}`)
  if (CO_AUTHOR.test(body)) out.push('remove the Co-authored-by trailer')
  return out
}

const SHA = /^[0-9a-f]{7,64}$/i

/** The commits in base..head, oldest first, merges skipped. */
export function commitsBetween(base, head, git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })) {
  if (!SHA.test(base) || !SHA.test(head)) throw new Error('base and head must be commit SHAs')
  const raw = git('log', '--no-merges', '--reverse', '--format=%H%x1f%B%x1e', `${base}..${head}`)
  return raw.split('\x1e').map(s => s.replace(/^\n+/, '')).filter(Boolean).map(s => {
    const [sha, message] = s.split('\x1f')
    return { sha, message: message ?? '' }
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [base, head] = process.argv.slice(2)
  if (base === '--message') {
    const problems = messageProblems(head ?? '')
    for (const p of problems) console.error(`- ${p}`)
    process.exit(problems.length ? 1 : 0)
  }
  if (!base || !head) { console.error('usage: node scripts/check-commits.mjs <base-sha> <head-sha>'); process.exit(2) }
  let commits
  try { commits = commitsBetween(base, head) } catch (e) { console.error(e.message); process.exit(2) }
  let failed = 0
  for (const { sha, message } of commits) {
    const problems = messageProblems(message)
    if (!problems.length) continue
    failed++
    console.error(`${sha.slice(0, 10)}  ${message.split('\n')[0]}`)
    for (const p of problems) console.error(`    - ${p}`)
  }
  if (failed) {
    console.error(`\n${failed} of ${commits.length} commit(s) need a fix. Rules: CONTRIBUTING.md#commits`)
    process.exit(1)
  }
  console.log(`${commits.length} commit(s) checked, all fine.`)
}
