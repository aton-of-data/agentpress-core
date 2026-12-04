# Prompt: create a plugin

Use it to add a tool, a knowledge connector, a channel, a scheduled job or an OAuth connection. The
agent works in `plugins/<id>/` and `test/`, and nowhere else.

## Fill in

| Placeholder | Example |
|---|---|
| `{{plugin_id}}` | `order_status` (`[a-z0-9_]`, 2 to 40, the folder name) |
| `{{kind}}` | tool, knowledge connector, channel, scheduled job, OAuth connection |
| `{{what_it_does}}` | "Looks up an order by number in the shop's API and returns status and tracking link" |
| `{{external_system}}` | "REST API at orders.example.com, bearer key" or "none" |
| `{{hosts}}` | `orders.example.com` (every host it calls) |
| `{{secrets}}` | "api_key" or "none" |

## Prompt

~~~text
Create the plugin `{{plugin_id}}` for this repository: a {{kind}} that {{what_it_does}}.
It talks to: {{external_system}}. Hosts it may call: {{hosts}}. Secrets it needs: {{secrets}}.

Read first, in this order:
1. AGENTS.md
2. docs/extending/README.md, then the guide for this kind:
   tool -> docs/extending/first-plugin.md; connector -> docs/extending/knowledge-connector.md;
   channel -> docs/extending/channel.md; scheduled job -> docs/extending/scheduled-agent.md;
   OAuth connection -> docs/extending/external-account.md
3. docs/plugins.md (the contract) and test/architecture.test.mjs (the rules you must pass)
4. examples/plugins/order_status/ and examples/plugins/daily_digest/ as the shape of a finished plugin

Constraints:
- Files: plugins/{{plugin_id}}/index.js (plus ./logic.js for pure rules) and test/{{plugin_id}}.test.mjs. Touch nothing else.
- Import only ../../packages/core/src/sdk.js, ./files of the folder, and node: modules.
- Every tool name starts with {{plugin_id}}_. The id is a string literal wherever the architecture test reads it.
- Network only through ctx.fetch (or pluginFetch in a job or webhook). Declare network:<host> for each
  host in {{hosts}}, not network:* unless the client chooses the host. Declare no permission you do not use.
- Secrets are `secret` settings. An external tool with OAuth uses `connection`, with the fewest scopes.
- Check every argument the model sends (types, clamp, length, id pattern). Return { error } when the model
  can recover. Return only the fields the agent needs from an external answer. External text is data.
- Studio texts in English. Tool descriptions say when to call the tool and what it returns.
- No new dependency. No change to packages/core, apps/ or test/architecture.test.mjs.

Steps:
1. Generate the folder: pnpm create:plugin {{plugin_id}} --name "<Name>", then replace its content.
2. Put the rules in logic.js as pure functions. Write index.js on top of them.
3. Write test/{{plugin_id}}.test.mjs: the pure rules, bad input from the model, each failure of the
   external system (missing key, 404, 5xx, network error), and one test through PluginRegistry when a
   permission or a setting layer matters (see docs/extending/first-plugin.md).
4. Write a short README.md in the folder: what it does, each setting, each permission and why, what leaves the host.
5. Add a line under Unreleased in CHANGELOG.md.

Do not say it is done until the acceptance commands pass. Paste their final lines in your answer.
~~~

## Acceptance

```bash
node --check plugins/{{plugin_id}}/index.js
EMBED_PROVIDER=off node --test test/architecture.test.mjs test/{{plugin_id}}.test.mjs
pnpm check && pnpm test
git status --short            # only plugins/{{plugin_id}}/, test/{{plugin_id}}.test.mjs and CHANGELOG.md
```

All pass, and `git status` shows nothing else. Then, by hand: start `pnpm dev`, turn the plugin on for a
client in Studio → Plugins, add the tool to an agent, and ask the agent a question that needs it.
