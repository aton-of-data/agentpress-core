// Where the platform files come from: the packed `template/` when this is the npm package,
// the repository itself when the CLI runs from a checkout (cli/ next to scripts/create.mjs).
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
export const PLATFORM = existsSync(join(PKG, 'template/scripts/create.mjs')) ? join(PKG, 'template') : dirname(PKG)
export const VERSION = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')).version

let cached
/** The generators (scripts/create.mjs), the same code `pnpm create:product` runs. */
export async function loadCreate() {
  return (cached ??= import(pathToFileURL(join(PLATFORM, 'scripts/create.mjs')).href))
}
