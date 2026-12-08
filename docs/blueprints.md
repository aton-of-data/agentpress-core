# Blueprints: a client in one file

A blueprint is a YAML file that describes a whole client: agents, knowledge, theme,
channels, plugins and local policy. Import it in Studio (Visão geral → Importar
blueprint) or drop it in `blueprints/` to seed it on first boot. Export any client back
to YAML from its header (secrets are stripped, so an export is shareable).

Importing a slug that already exists updates that client and publishes a new version.
A guide to writing one: [extending/blueprint.md](extending/blueprint.md).

```yaml
format: 1                        # blueprint format. Missing = 1. Export writes it.
slug: minha-loja                 # [a-z0-9-], becomes /c/minha-loja
policy:                          # optional LOCAL policy; can only narrow the global one
  monthlyBudgetUsd: 10
spec:
  name: Minha Loja
  language: pt-BR
  persona: |                     # shared by every agent: tone, fixed rules
    Você é a assistente da Minha Loja. Seja breve e cordial.
  agents:                        # 1..20
    - slug: vendas
      name: Vendas
      description: >-            # the ROUTER reads this: specific words win routing
        Preços, estoque, tamanhos, formas de pagamento, frete.
      instructions: |
        Responda com base nos documentos. Use calculator_calculate para parcelas.
      tier: small                # small | large (mapped to models by the global policy)
      tools: [knowledge_search, calculator_calculate, lead_capture_save]
      max_steps: 3               # model calls per answer (capped by policy)
      max_tokens: 400            # optional cap on each model completion (64–4096)
  skills:                        # quick-start buttons in the chat, pinned to an agent
    - { name: frete, label: Calcular frete, prompt: "Quanto fica o frete para o CEP ", agent: vendas }
  tools:                         # declarative HTTP tools (needs the http_tools plugin)
    - name: consultar_pedido
      description: Status de um pedido pelo número.
      method: GET
      url: https://api.minhaloja.com/orders/{order_id}
      parameters: { order_id: { type: string, description: número do pedido } }
      timeout_s: 8
  theme:
    title: Minha Loja
    accent: "#7c3aed"
    mode: light                  # light | dark
    welcome: Oi! Como posso ajudar?
    starters: [Prazo de entrega, Trocas e devoluções]
    hide_branding: false         # true hides "Feito com AgentPress"; needs the Enterprise feature white_label
  channels:
    web: { enabled: true, error_message: "Tive um problema. Tente de novo." }
    whatsapp: { enabled: false }
  plugins:                       # per-client plugin toggles and (non-secret) settings
    business_hours: { enabled: true, open_hour: 9, close_hour: 18 }
knowledge:                       # markdown; headings help the search split topics
  - title: Trocas e devoluções
    text: |
      # Trocas
      Até 30 dias após o recebimento...
```

## Keys

| Level | Keys |
|---|---|
| top | `format`, `slug`, `managed`, `version`, `evals_file`, `policy`, `collections`, `spec`, `knowledge`, `evals` |
| `spec` | `name`, `language`, `persona`, `agents`, `skills`, `tools`, `theme`, `channels`, `plugins`, `rules` |
| `agents[]` | `slug`, `name`, `description`, `instructions`, `tier`, `tools`, `max_steps`, `max_tokens`, `sources` |

The importer is strict. An unknown key at the top level, in `spec` or in an agent is refused, with the
key's path in the error. Keys that were retired are refused too (see [Retired keys](#retired-keys)).

## Rules the importer enforces

`validateSpec` (in `packages/core/src/blueprints.js`) refuses: a missing name, invalid or
repeated agent slugs, more than 20 agents or 30 HTTP tools, a persona or instructions
over 20,000 characters, a spec over 256 KB, and HTTP tools with non-http(s) URLs or
with a `{param}` placeholder in the scheme, host or port (placeholders are filled by the
model, so they may only appear in the path or query).

The importer also:

- checks the blueprint's top-level `policy` with the same rules as a Studio save
  (`validateLocalPolicy`): it can only narrow the platform policy;
- moves `spec.plugins` into the plugin tables and keeps it out of the stored spec, so
  plugin settings (secrets included) are never shown to people who can only read the
  spec;
- merges plugin settings into what is already stored. Exported blueprints have their
  secrets removed, so re-importing one keeps the credentials the client already has.

## Writing agents that route well

Routing costs nothing because it is lexical: the words of the customer's message are
matched against each agent's `name`/`slug` (weight 3) and `description` (weight 1), and
the conversation stays with the current agent unless another wins clearly. So:

- Put the words customers actually use in `description` ("parcelar", "boleto", "dor").
- Keep agents' vocabularies distinct; overlap makes routing sticky.
- With more than one agent, each can call `transfer_to_agent` to hand over.

## Retired keys

These keys are refused on import and dropped from drafts. Edit the file, then import it again.

| Retired key | Replace with |
|---|---|
| `spec.policy` | the platform policy, or the client's top-level `policy:` |
| `spec.director` | the `director` plugin with `plays` ([product.md](product.md#closed-answers-the-director-plugin)) |
| `agents[].knowledge` | `agents[].sources` |
| `agents[].temperature` | remove it |
| `theme.show_trace` | remove it |

## Managed blueprints

A blueprint the repository owns can follow it on every deploy:

```yaml
slug: acme
managed: true          # the file is the source of truth for this client
version: 2             # bump it to apply the file again
evals_file: ../evals/acme.evals.yaml   # optional, saved as the client's eval suite
```

On boot, a managed blueprint whose `version` is above the one this database last applied
(setting `blueprint_sync:<slug>`) is imported again: published, or submitted for review when
the network requires it. The audit records it as `system:blueprint-sync`. Studio edits to that
client are replaced, though earlier versions stay in Versões for rollback, so mark a blueprint
managed only when the repository owns that client. On a new database the client is created by
the sync, not the first-boot seed. `evals_file` must stay inside the project; the Vercel build
bundles `evals/*.evals.yaml`.
