// Plain ANSI, no dependencies. Colour only on a TTY, never with NO_COLOR, TERM=dumb or FORCE_COLOR=0.
const enabled = stream => {
  if (process.env.NO_COLOR) return false
  if (process.env.TERM === 'dumb') return false
  if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== '') return process.env.FORCE_COLOR !== '0'
  return Boolean(stream.isTTY)
}
const paint = (code, stream) => s => (enabled(stream) ? `\x1b[${code}m${s}\x1b[0m` : String(s))
export const out = { bold: paint(1, process.stdout), dim: paint(2, process.stdout), red: paint(31, process.stdout), green: paint(32, process.stdout), yellow: paint(33, process.stdout), cyan: paint(36, process.stdout) }
export const errc = { bold: paint(1, process.stderr), red: paint(31, process.stderr), yellow: paint(33, process.stderr) }

export const say = (s = '') => process.stdout.write(`${s}\n`)
export const warn = s => process.stderr.write(`${errc.yellow('warning:')} ${s}\n`)

/** An error the CLI prints without a stack. `exit` 2 is a usage mistake, 1 a refusal or a failure; `label` replaces "error:" (another language). */
export class CliError extends Error {
  constructor(message, { exit = 1, hint, label } = {}) { super(message); this.exit = exit; this.hint = hint; this.label = label }
}
export const usageError = (message, hint) => new CliError(message, { exit: 2, hint })

/** Edit distance, to suggest the command or flag the person meant. */
export function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}
export function closest(word, list) {
  let best, score = Infinity
  for (const w of list) { const s = distance(word, w); if (s < score) { score = s; best = w } }
  return score <= Math.max(2, Math.floor(word.length / 3)) ? best : undefined
}
