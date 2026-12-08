// Which JavaScript runtime runs this script, and where a Node binary is when one is needed.
// Dependency-free: scripts and tests import it, and nothing here touches the platform.

/** True when this process runs under Bun. */
export const isBun = typeof globalThis.Bun !== 'undefined'

/** `'bun'` or `'node'`. */
export const runtimeName = isBun ? 'bun' : 'node'

/** The Bun version this project targets. It is a floor we chose, not a version the suite was run on. */
export const BUN_MIN = '1.2.0'

/**
 * Compare two dotted versions numerically ("1.10.0" > "1.9.2"). Missing parts count as 0.
 * @param {string} a
 * @param {string} b
 * @returns {number} negative, zero or positive
 */
export function compareVersions(a, b) {
  const x = String(a).split('.').map(n => parseInt(n, 10) || 0)
  const y = String(b).split('.').map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(x.length, y.length, 3); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d }
  return 0
}

/**
 * Is this Bun version at least BUN_MIN?
 * @param {string} version
 */
export const bunOk = version => compareVersions(version, BUN_MIN) >= 0

/** The running Bun version, or undefined on Node. */
export const bunVersion = () => globalThis.Bun?.version

/**
 * Path to a Node binary, for subcommands only Node has (`--check`, `--test`).
 * On Node it is `process.execPath`. On Bun `process.execPath` is the bun binary,
 * so it is `PRESS_NODE_BIN` or `node` from PATH.
 * @param {{ isBun?: boolean, execPath?: string, env?: Record<string, string|undefined> }} [o] injectable for tests
 * @returns {string}
 */
export function nodeBin({ isBun: bun = isBun, execPath = process.execPath, env = process.env } = {}) {
  return bun ? (env.PRESS_NODE_BIN || 'node') : execPath
}

/**
 * Which runtime should run the server harness: `PRESS_RUNTIME` or `--runtime=<x>` (the flag wins).
 * Anything but `bun` is `node`.
 * @param {string[]} [argv]
 * @param {Record<string, string|undefined>} [env]
 * @returns {'bun'|'node'}
 */
export function serverRuntime(argv = [], env = process.env) {
  const flag = argv.find(a => a.startsWith('--runtime='))?.slice('--runtime='.length)
  return String(flag ?? env.PRESS_RUNTIME ?? '').toLowerCase() === 'bun' ? 'bun' : 'node'
}
