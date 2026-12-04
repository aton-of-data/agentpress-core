# A blueprint: a whole client in one file

A blueprint is a YAML file that describes a client: its agents, knowledge, theme, channels, plugin
settings and local policy. It is how a product ships its clients, how an operator moves one between
environments, and how a plugin author shows a plugin working.

The field reference is [../blueprints.md](../blueprints.md). This page is about writing one that
holds up.

## A small, complete one

```yaml
# file: blueprints/acme.yaml
format: 1
slug: acme                     # the chat is at /c/acme
spec:
  name: Acme
  language: en
  persona: |
    You are Acme's assistant. Be brief and polite. Facts come only from the knowledge base.
  agents:
    - slug: support
      name: Support
      description: Orders, delivery times and returns.
      instructions: Answer from the knowledge base. Say when you do not know, and offer a person.
      tier: small
      tools: [knowledge_search]
      max_steps: 3
  plugins:
    human_handoff: { enabled: true }
knowledge:
  - title: Delivery
    text: |
      # Delivery
      Orders arrive within 5 business days. Express arrives in 2.
```

## How it gets into the platform

| Way | When | Effect |
|---|---|---|
| A file in `blueprints/` | first boot, only on an **empty** client table | seeds the client. `managed: true` files are skipped here (below) |
| Studio → Visão geral → Importar blueprint | any time | creates the client, or updates the one with that slug and publishes a new version |
| `managed: true` | every boot | the repository owns the client: it is imported again when `version` goes up |

Import is strict. An unknown key at the top, in `spec` or in an agent is refused with its path in the
error. So is a retired key. Secrets are never in a blueprint: an export strips them, and a re-import
keeps the credentials the client already has.

## Writing it well

- **Agent `description` is the router.** Routing is lexical and free: the words of the customer's
  message are matched against each agent's `name`, `slug` and `description`. Put the words customers
  use in it, and keep agents' vocabularies apart. With more than one agent, each can hand over with
  `transfer_to_agent`.
- **`tools` are an allow-list.** An agent calls only the tools it lists, and only if the plugin is on
  for the client. Name `knowledge_search` for knowledge, your plugin's tools for the rest.
- **Tool names carry the plugin id.** A plugin that turns on with the blueprint appears under
  `spec.plugins.<id>` with `enabled` and its non-secret settings. A plugin with `impliedBy` turns
  itself on for a spec that implies it (`channels.whatsapp.enabled` implies `channel_whatsapp`).
- **A public chat is public.** Anything in `persona`, `instructions` and `knowledge` can leak
  through a clever question. No secrets, no real personal data, no internal URLs.
- **A task agent is not a chat agent.** Mark an agent that only works board cards with
  `internal: true` ([scheduled-agent.md](scheduled-agent.md)). It never takes a customer message.
- **Limits**: up to 20 agents, 30 HTTP tools, 20,000 characters in a persona or an agent's
  instructions, 256 KB for the spec. `validateSpec` lists every problem at once.

## Declarative HTTP tools

A client can give an agent a read-only API without a plugin, with `spec.tools` and the
`http_tools` plugin:

```yaml
spec:
  tools:
    - name: order_lookup
      description: Status of an order by its number.
      method: GET
      url: https://api.acme.example/orders/{order_id}
      parameters: { order_id: { type: string, description: order number } }
      timeout_s: 8
  plugins:
    http_tools: { enabled: true }
```

The model fills `{order_id}`, so a placeholder may sit only in the path or query. A placeholder in
the scheme, host or port is refused: it would let the model choose where the call goes. Reach for a
plugin when you need to shape the answer, hide a key, or make more than one call
([first-plugin.md](first-plugin.md)).

## Ship the evals with it

```yaml
slug: acme
evals_file: ../evals/acme.evals.yaml   # saved as the client's eval suite on import
```

or an `evals:` key with the suite inline. Generate the first draft with
`pnpm eval:generate blueprints/acme.yaml > evals/acme.evals.yaml`, review it
([evals.md](evals.md)), and the client travels with its proof. `evals_file` must stay inside the
project.

## Managed blueprints

```yaml
slug: acme
managed: true       # the file is the source of truth for this client
version: 2          # raise it to apply the file again
```

A managed blueprint whose `version` is above the one the database last applied is imported again at
boot: published, or sent for review when the network requires it. Studio edits to that client are
replaced, though earlier versions stay in **Versões** for rollback. Mark a blueprint managed only
when the repository owns that client.

## Check it

```bash
pnpm test        # imports every file in blueprints/ and blueprints/examples/ through the real importer
```

Put a sample client in `blueprints/examples/`: it is imported by the tests and never seeded, which
makes it the right home for the blueprint that goes with a plugin you contribute.
