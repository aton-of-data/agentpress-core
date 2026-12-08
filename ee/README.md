# ee/: Enterprise plugins

This folder holds the plugins of the Enterprise edition ([docs/enterprise.md](../docs/enterprise.md)).
Each subfolder is a normal AgentPress plugin that names a licence `feature`. Without a licence key
that carries the feature, the plugin is off everywhere.

## Licence

| Where | Licence |
|---|---|
| `ee/` | [ee/LICENSE](LICENSE): source-available, commercial. A DRAFT until a lawyer has read it |
| everything outside `ee/` | Apache-2.0, see [LICENSE](../LICENSE) |

You may read, change and test the code here. Using it in production needs a valid Enterprise key or
agreement. You may not redistribute `ee/` apart from the product. The full text is in `ee/LICENSE`.

## Rules

- Each subfolder is a plugin: `ee/<id>/index.js`, with `id` equal to the folder name. It sets
  `feature` in `definePressPlugin`.
- The same architecture rules as `plugins/` apply, and `test/architecture.test.mjs` checks both
  folders: a plugin imports only `packages/core/src/sdk.js`, its own files and `node:` modules;
  network only through `ctx.fetch` or `pluginFetch`; no SQL; tool names start with the plugin id.
- The core never imports `ee/` and never names an Enterprise plugin. A plugin reaches the core only
  through the SDK.
- The platform loads `./plugins` and `./ee` (`pluginDirs` in `profiles/press/cordis.patch.yml`). The
  Vercel build copies `ee/` when it exists.
- Tests for a plugin go in `test/<id>.test.mjs`, like any plugin.

## Plugins here

| Folder | Feature | What it does |
|---|---|---|
| `sso_oidc` | `sso` | Studio sign-in with any OpenID Connect provider |

## Add a feature

1. Does the SDK already have an extension point for it (a tool, a hook, a channel, a connection, a
   sign-in method)? Then write a plugin: `pnpm create:plugin <id> --name "X"`, move the folder to
   `ee/<id>/`, and add `feature: '<name>'`.
2. If the feature needs data only the core holds (roles, the audit log), it is core code gated with
   `hasFeature`, not a plugin. [docs/decisions/0009](../docs/decisions/0009-enterprise-features-in-ee-and-core.md)
   explains the line.
3. Add the feature name to the docs ([docs/editions.md](../docs/editions.md),
   [docs/enterprise.md](../docs/enterprise.md)) and a test that fails without the key.
4. Run `pnpm check && pnpm test`.
