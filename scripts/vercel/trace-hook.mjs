// Records every module file the process loads (ESM and CJS, including .node addons),
// so the Vercel build can ship only the packages the host really uses.
// Usage: node --import ./scripts/vercel/trace-hook.mjs ...   (PRESS_TRACE_OUT=file)
import { registerHooks } from 'node:module'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const out = process.env.PRESS_TRACE_OUT
const seen = new Set()
registerHooks({
  resolve(specifier, context, next) {
    const r = next(specifier, context)
    if (out && r.url?.startsWith('file:') && !seen.has(r.url)) {
      seen.add(r.url)
      try { appendFileSync(out, fileURLToPath(r.url) + '\n') } catch {}
    }
    return r
  },
})
