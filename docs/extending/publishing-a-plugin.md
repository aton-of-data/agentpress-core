# Publishing a plugin

There is no plugin registry and no installer yet. A plugin is a folder, so publishing means
making that folder easy to find, read, trust and copy. This page says what to put in it and the
three ways to share it.

## What a plugin is, for whoever installs it

A folder `plugins/<id>/` with an `index.js` that default-exports `definePressPlugin({...})`. The
core loads every such folder at boot, except names starting with `_`. A plugin that throws while
loading is skipped and logged; the platform keeps running.

Because a plugin imports the SDK by a relative path (`../../packages/core/src/sdk.js`, the only
core import the architecture test allows), it works when it sits in `plugins/<id>/` of a platform
checkout or a product made from it. It cannot be `npm install`ed into `node_modules` and loaded
from there.

Plugin code is trusted code in the same process ([security.md](../security.md#plugins-are-trusted-code)).
Whoever copies your folder is trusting you. Earn it with the checklist below.

## Three ways to share

| Way | Good for | How |
|---|---|---|
| A pull request here | a plugin most products want | Add `plugins/<id>/`, its test in `test/`, a line in [CHANGELOG.md](../../CHANGELOG.md) under **Unreleased**. [CONTRIBUTING.md](../../CONTRIBUTING.md) has the rules. A plugin that is useful but narrow (one vendor, one country) may be asked to live in its own repository. |
| Your own repository | a plugin you maintain | Keep the folder at the root of the repo, or under `plugins/<id>/` so a copy is one command. Tag releases. Say which platform version you tested. |
| A tarball or npm package | a plugin for a team | Publish the folder as the package contents (no runtime dependencies, `files` lists only the folder). The package is a carrier: the user extracts it into `plugins/<id>/`. Publish with `npm publish --provenance` from CI so the package says which commit built it. |

Installing a shared plugin:

```bash
cp -R path/to/<id> plugins/<id>     # or extract the tarball there
pnpm check && pnpm test             # the architecture test judges the new folder
```

Then restart. Turn it on per client in Studio → Plugins, or in a blueprint under `spec.plugins`.

`press-core` also has a `pluginDirs` list and a `disabledPlugins` list
(`profiles/press/cordis.patch.yml`). `pluginDirs` can name a second folder of plugins. The
architecture test only reads `plugins/`, so a plugin elsewhere is not checked unless you run the same
checks on that folder. `disabledPlugins` skips a shipped plugin by folder name.

## Before you publish

**The folder**

- [ ] `index.js` default-exports `definePressPlugin`. The `id` is `[a-z0-9_]`, 2 to 40 characters, and
      equals the folder name.
- [ ] A `README.md` in the folder: what it does, what each setting means, what each permission is
      for, and what leaves the host (which hosts, which fields).
- [ ] A licence for the folder if the repository's differs.
- [ ] No secret, no real personal data, no private URL, no `.env`. Run `git grep -nE 'sk-|AKIA|BEGIN .*KEY'`.

**The contract**

- [ ] `version` follows semver and is bumped on every change. Studio shows it.
- [ ] Every tool name starts with `<id>_`. They share one global namespace.
- [ ] Permissions are the least that work: `network:<host>` instead of `network:*` when the host is
      fixed, `storage` only if you use `ctx.kv`. Each one is explained in the README.
- [ ] Secrets are `secret` settings. An external tool with OAuth uses `connection`, with the fewest
      scopes ([external-account.md](external-account.md)).
- [ ] The tool description tells the model when to call it and what it returns. Tool arguments are
      checked: numbers clamped, strings capped, ids matched against a pattern.
- [ ] Failures the model can recover from come back as `{ error }`, not as a throw.
- [ ] You use only the stable surface ([stability.md](../stability.md#stable-surface)): the SDK
      exports and the documented context. If you call `press.store` in `setup`, as the scheduled
      plugins do, say so in the README and name the platform version you tested.

**The proof**

- [ ] A test for the pure logic and one for the tool through a stand-in context
      ([first-plugin.md](first-plugin.md)).
- [ ] `pnpm check && pnpm test` pass on Node 22.19 and 24.
- [ ] Evals: scenarios that make the model call the tool, and one prompt-injection case if the tool
      returns text from outside ([evals.md](evals.md)).

## Releasing a change

- **A new setting or tool**: MINOR. Existing clients keep working.
- **A renamed tool**: keep the old name working with `formerly: ['old_name']` on the tool. A
  published client version is immutable and may name a tool for years. The core then translates the
  old name in agent tool lists, prompts, policies and saved eval suites.
- **A removed tool, a changed meaning, a removed setting key**: MAJOR. Say how to migrate in the
  README. Do not reuse a removed tool name for something else.
- **A new permission**: say so in the release note. A client that turned the plugin on saw the old
  list, and the new one widens what the plugin can do.

## When someone reports a problem

Plugin code that escapes a guarantee [security.md](../security.md) makes (reading another client's
data, reaching a private address, using a permission it did not declare) is a security issue in
whatever repository holds it. If it is a plugin in this repository, report it as
[SECURITY.md](../../SECURITY.md) says. If it is yours, say where to report it in your README.
