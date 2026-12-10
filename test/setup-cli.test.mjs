import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { deploymentUrl } from '../cli/lib/setup.mjs'

test('setup: the deployment URL is read from what `vercel deploy` prints on stdout', () => {
  assert.equal(deploymentUrl('https://my-app-abc123-team.vercel.app\n'), 'https://my-app-abc123-team.vercel.app')
  assert.equal(deploymentUrl('my-app-abc123-team.vercel.app'), 'https://my-app-abc123-team.vercel.app')
  assert.equal(deploymentUrl('Production: https://my-app-abc123.vercel.app [3s]'), 'https://my-app-abc123.vercel.app')
  assert.equal(deploymentUrl('https://my-app.vercel.app.evil.com'), null, 'a look-alike host is refused')
  assert.equal(deploymentUrl('Production: https://my-app-abc123-team.vercel.app [3m]\n'), 'https://my-app-abc123-team.vercel.app')
  assert.equal(deploymentUrl(JSON.stringify({ deployment: { url: 'my-app-x.vercel.app' } })), 'https://my-app-x.vercel.app')
  assert.equal(deploymentUrl(JSON.stringify({ url: 'my-app-y.vercel.app' })), 'https://my-app-y.vercel.app')
  assert.equal(deploymentUrl(''), null)
})

test('setup: no secret is typed, no .env is written, variables go to Vercel on stdin', () => {
  const src = readFileSync(new URL('../cli/lib/setup.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /writeFileSync|setRawMode|PRESS_ADMIN_PASSWORD|API_KEY/)
  assert.match(src, /function setEnv\(cwd, name, value, \{ sensitive = true \} = \{\}\)/, 'secrets are sensitive unless a call says otherwise')
  assert.match(src, /'env', 'add', name, '--environment', 'production', '--force', \.\.\.\(sensitive \? \['--sensitive'\] : \[\]\), '--yes'\], \{ input: value/)
  assert.deepEqual([...src.matchAll(/sensitive: false/g)].length, [...src.matchAll(/setEnv\(root, 'PRESS_PUBLIC_URL'/g)].length, 'only the public URL is not sensitive')
  assert.match(src, /'--billing-plan'/)
  assert.match(src, /'--meta'/)
  assert.doesNotMatch(src, /'-m'|'--plan'/)
})
