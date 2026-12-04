# Example plugins

Two small, complete plugins. They are **not loaded**: the core reads `plugins/`, not this folder.
They exist to be read, run and copied.

| Folder | Shows | Extension point |
|---|---|---|
| [`order_status/`](order_status/README.md) | a tool that looks up an order in an HTTP API, with a secret, a host permission, argument checks and an answer that keeps only safe fields | tool |
| [`daily_digest/`](daily_digest/README.md) | a plugin with no tools: a job that runs on a schedule and posts a daily summary to a webhook, at most once a day | scheduled job |

## Run their tests

No database and no model key are needed. From the repository root:

```bash
node --test examples/plugins/*/test.mjs
```

`test/examples.test.mjs` (part of `pnpm test`) also checks that each example has a valid id, tool
names with the plugin id as prefix, only allowed imports, a README and a test.

## Use one

```bash
cp -R examples/plugins/order_status plugins/order_status
sed -i.bak "s#'../../../packages/core/src/sdk.js'#'../../packages/core/src/sdk.js'#" plugins/order_status/index.js && rm plugins/order_status/index.js.bak
rm plugins/order_status/test.mjs     # keep it if you move it to test/ and fix its import of ./index.js
pnpm check && pnpm test
```

The `sed` line fixes the one import that changes with depth: from `examples/plugins/<id>/` the SDK is
three levels up, from `plugins/<id>/` two. Then edit the host name, the settings and the fields to
match your system, restart, and turn the plugin on for a client in Studio → Plugins.

Step by step: [docs/extending/first-plugin.md](../../docs/extending/first-plugin.md). Other kinds of
extension: [docs/extending/](../../docs/extending/README.md).
