# Reference

Lookup pages. Two of them are checked by `test/openapi.test.mjs`, so they cannot fall behind the code.

| Page | What it holds | Checked against |
|---|---|---|
| [configuration.md](configuration.md) | Every environment variable and every key of the `press-core` host row, with defaults | the variables read in `packages/core/src` and `scripts/dev.mjs`, `config/providers.yaml`, the `Config` schema |
| [openapi.yaml](openapi.yaml) | OpenAPI 3.1 for the admin API (`/press/api`) and the public API (`/press/v1`) | the route tables in `packages/core/src/http.js` |
| [http-api.md](http-api.md) | How to use the API: tokens, errors, rate limits, `curl` examples | run against a local server |

`node scripts/openapi.mjs` prints the routes found in `http.js`, one `METHOD /path` per line.

Related pages elsewhere in `docs/`:

- [../cli.md](../cli.md): the `agentpress-core` command line.
- [../plugins.md](../plugins.md): the plugin contract (SDK, tool context, hooks, settings).
- [../blueprints.md](../blueprints.md): the blueprint format, key by key.
- [../stability.md](../stability.md): what is stable, what is internal, and the rules for changing it.
- [../deployment.md](../deployment.md): running in production, including the Vercel variables.
