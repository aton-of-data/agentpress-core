/**
 * A small semver range check, with no dependency. It reads a plugin's
 * `requires` field against the platform version.
 *
 * A range is one or more space-separated comparators, all of which must hold:
 * `>=1.0.0`, `>1.0.0`, `<=2.0.0`, `<2.0.0`, `=1.2.3` (or a bare `1.2.3`) and
 * the caret `^1.2.0`. There is no `||`, no `x` range and no pre-release tag.
 *
 * @module
 */

const VERSION = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/
const COMPARATOR = /^(>=|<=|>|<|=|\^)?(\d{1,9}\.\d{1,9}\.\d{1,9})$/

/** @returns {number[]|null} `[major, minor, patch]`, or null when `v` is not `x.y.z` */
function parse(v) {
  const m = VERSION.exec(typeof v === 'string' ? v.trim() : '')
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  return 0
}

/** Upper bound (exclusive) of a caret range: `^1.2.3` → `2.0.0`, `^0.2.3` → `0.3.0`, `^0.0.3` → `0.0.4`. */
function caretCeiling([major, minor, patch]) {
  if (major > 0) return [major + 1, 0, 0]
  if (minor > 0) return [0, minor + 1, 0]
  return [0, 0, patch + 1]
}

/**
 * Parse a range into comparators.
 * @param {unknown} range
 * @returns {Array<[string, number[]]>|null} null when the range is malformed
 */
function comparators(range) {
  if (typeof range !== 'string' || range.length > 100) return null
  const parts = range.trim().split(/\s+/)
  if (!parts[0]) return null
  const out = []
  for (const part of parts) {
    const m = COMPARATOR.exec(part)
    if (!m) return null
    const v = parse(m[2])
    if (m[1] === '^') out.push(['>=', v], ['<', caretCeiling(v)])
    else out.push([m[1] ?? '=', v])
  }
  return out
}

/**
 * Is `range` a well-formed range?
 * @param {unknown} range
 * @returns {boolean}
 */
export function validRange(range) {
  return comparators(range) !== null
}

/**
 * Does `version` satisfy `range`? A malformed version or range never satisfies.
 * @param {string} version  `1.2.3`
 * @param {string} range    `>=1.0.0 <2.0.0`, `^1.2.0`
 * @returns {boolean}
 */
export function satisfies(version, range) {
  const v = parse(version)
  const cs = comparators(range)
  if (!v || !cs) return false
  return cs.every(([op, w]) => {
    const c = compare(v, w)
    return op === '>=' ? c >= 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : op === '<' ? c < 0 : c === 0
  })
}

/**
 * Why a plugin cannot run on this platform version, or null when it can.
 * @param {{ id?: string, requires?: string }|undefined} def  a plugin definition
 * @param {string} platformVersion
 * @returns {string|null}
 */
export function requiresProblem(def, platformVersion) {
  if (!def?.requires || satisfies(platformVersion, def.requires)) return null
  return `plugin ${def.id ?? '?'} requires platform ${def.requires}, this is ${platformVersion}`
}

/**
 * Is version `a` newer than version `b`? Both must be `x.y.z`; anything else is false.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function isNewer(a, b) {
  const x = parse(a)
  const y = parse(b)
  return !!x && !!y && compare(x, y) > 0
}
