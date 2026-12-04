// Paths that must not appear in the production artifact (.vercel/output).
// Client blueprints (blueprints/*.yaml) and eval suites (evals/*.evals.yaml)
// are runtime input and stay. Documentation and coding-agent files do not.
import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const AGENT_DIRS = new Set(['.claude', '.cursor', '.agents', '.codex'])
const AGENT_FILES = new Set(['.cursorrules', '.cursorignore'])

/** @param {string} rel path relative to the repo or to an output tree */
export function isExcludedFromProd(rel) {
  const norm = String(rel ?? '').replaceAll('\\', '/').replace(/^\.\//, '')
  if (!norm || norm === '.') return false
  const parts = norm.split('/').filter(Boolean)
  if (parts.some(p => p === 'docs' || AGENT_DIRS.has(p))) return true
  const base = parts[parts.length - 1]
  if (base.toLowerCase().endsWith('.md')) return true
  if (AGENT_FILES.has(base)) return true
  return false
}

/** Relative paths under `root` that the production artifact must not contain. */
export function leakedProdPaths(root) {
  const bad = []
  const walk = dir => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const rel = relative(root, join(dir, e.name)).replaceAll('\\', '/')
      if (isExcludedFromProd(rel)) bad.push(rel)
      else if (e.isDirectory() && !e.isSymbolicLink()) walk(join(dir, e.name))
    }
  }
  walk(root)
  return bad
}
