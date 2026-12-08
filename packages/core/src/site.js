/**
 * The landing page (apps/site), as the host and the Vercel build both find it.
 *
 * @module
 */

import { readdirSync } from 'node:fs'
import { extname } from 'node:path'

/** Extensions a landing file may have: nothing else in apps/site is ever served. */
const SITE_EXT = new Set(['.html', '.css', '.js', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico', '.txt', '.xml', '.json', '.woff2', '.webmanifest'])
const SITE_SECTION = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** Folders of apps/site that would shadow a platform route. */
const SITE_RESERVED = new Set(['press', 'c'])

/**
 * A web address without its trailing slashes. A loop, not `/\/+$/`: that pattern
 * rescans the rest of the string from every slash, so a long run of them is quadratic.
 * @param {unknown} url
 */
export function trimSlashes(url) {
  const s = String(url ?? '')
  let end = s.length
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--
  return s.slice(0, end)
}

/** Studio and the chat page import `/analytics.js` from the landing; a product without one gets this no-op. */
export const ANALYTICS_STUB = 'export function track() {}\n'

/**
 * What the landing (apps/site) holds, read at boot: the files at its root
 * (served at `/<name>`, with `__SITE_URL__` filled in) and its sections, one
 * folder each with generated pages (`/<section>/` and `/<section>/<slug>/`).
 * Only lowercase slug folders and known extensions count, so a request can
 * never name a path outside the folder. A product without apps/site gets empty sets.
 * @param {string} dir  apps/site
 * @returns {{ files: Set<string>, sections: Set<string>, notFound: boolean }} `notFound`: the site has its own 404.html
 */
export function discoverSite(dir) {
  const files = new Set()
  const sections = new Set()
  let notFound = false
  let entries = []
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { /* no landing page */ }
  for (const e of entries) {
    if (e.isFile() && e.name === '404.html') notFound = true
    else if (e.isDirectory() && SITE_SECTION.test(e.name) && !SITE_RESERVED.has(e.name)) sections.add(e.name)
    else if (e.isFile() && !e.name.startsWith('.') && SITE_EXT.has(extname(e.name))) files.add(e.name)
  }
  return { files, sections, notFound }
}
