#!/usr/bin/env node
// `prepack`: build the template the package ships (the platform files a product is
// made of, tests that cannot survive in a product already dropped, and the files npm
// would drop from a tarball under other names: see DOTFILES in scripts/create.mjs).
// `postpack` (--clean) removes it again, so the repository never keeps a stale copy.
import { copyFileSync, existsSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..')
const repo = join(pkg, '..')
const template = join(pkg, 'template')
const license = join(pkg, 'LICENSE')
const notice = join(pkg, 'NOTICE')

if (process.argv.includes('--clean')) {
  rmSync(template, { recursive: true, force: true })
  rmSync(license, { force: true })
  rmSync(notice, { force: true })
} else {
  if (!existsSync(join(repo, 'scripts/create.mjs'))) {
    console.error('stage: run this from the repository (scripts/create.mjs not found next to cli/)')
    process.exit(1)
  }
  const { stageTemplate } = await import(join(repo, 'scripts/create.mjs'))
  stageTemplate(template)
  copyFileSync(join(repo, 'LICENSE'), license)
  // NOTICE says which files (template/ee/) are under the Enterprise licence instead.
  copyFileSync(join(repo, 'NOTICE'), notice)
}
