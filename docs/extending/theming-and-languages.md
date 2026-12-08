# Theming and languages

Two things make a product look like yours: the **theme** of each client (colours, type, texts) and
the **language** of the texts around it. Neither needs a change to `packages/core` or `apps/`.

The complete language guide (how a language is chosen, what is translated, how to add one) is
[../i18n.md](../i18n.md). This page covers what an extension author needs.

## The theme of a client

`spec.theme` in the blueprint, or Studio → Tema. The white-label chat (`/c/<slug>`) reads it.

```yaml
spec:
  theme:
    title: Acme Help             # window title and header
    tagline: Answers, day and night
    mode: dark                   # light (default) | dark
    accent: "#3b82f6"            # #rrggbb only
    accent_2: "#22c55e"
    background: "#0b1220"        # background, surface and text apply in light mode only
    surface: "#111a2e"
    text: "#e5edf8"
    font: rounded                # system (default) | rounded | serif
    font_url: https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap
    font_family: Inter           # the family font_url loads
    radius: round                # square | round | (default)
    logo_url: https://acme.example.com/logo.png
    welcome: Hi, I'm the Acme assistant. Ask me about orders and delivery.
    placeholder: Type your question…
    starters: [Where is my order?, Return an item]
```

What the importer checks, so a bad value fails before it reaches a page:

| Key | Rule |
|---|---|
| `accent`, `accent_2`, `background`, `surface`, `text` | `#rrggbb` |
| `logo_url` | an `https` address, or a path starting with `/` |
| `font_url` | a Google Fonts stylesheet, `https://fonts.googleapis.com/css2?...` (the chat's CSP allows nothing else) |
| `source_url` | an `https` address |
| `email` | the client's e-mail look: `enabled`, `logo_url`, `signature`, `footer`, `templates` |

Other keys (`title`, `tagline`, `welcome`, `starters`, `mode`, `font`, `radius`, `placeholder`) are
free text or a short list of values. The importer refuses a retired key (`theme.show_trace`).

`hide_branding: true` hides the "Feito com AgentPress" link at the bottom of the public chat. It works
only when the installation's key has the `white_label` feature ([editions.md](../editions.md)); otherwise the
link stays. The value must be `true` or `false`.

An agent has its own small theme, for the chat of a client with several: `agents[].theme` with
`color` (`#rrggbb`), `avatar` (up to four characters, or an `https` image) and `display_name`
(up to 60 characters).

**Brand import.** In Studio, *Novo cliente* then *Importar marca* reads a client's site and proposes
the name, logo, palette and font. Review it: it is a proposal.

**Product-wide look.** The Studio and the chat are static files in `apps/studio/` and `apps/web/`.
They are platform paths: do not edit them in a product ([product.md](../product.md#platform-and-product)).
Everything a client sees that you may change is in its theme and its e-mail templates.

## Languages

Three are supported: `pt-BR`, `en` and `es`.

| Where | Setting |
|---|---|
| a client | `spec.language` in the blueprint (`pt-BR`, `en` or `es`) |
| the product | `language` in `config/product.yaml`: the default of new clients and of Studio |

Each client sets its own `persona` and `instructions` in the language its customers speak. The
platform does not translate what a client writes.

### Catalogs

Texts of the platform (Studio, the chat, messages built in the core) are translated from flat
JSON catalogs, `{ "source text": "translation" }`, where **the source text is the key** and is
Portuguese. A missing entry shows the source text, never a code. A translation keeps the same
`{variables}` as its key.

| File | Holds |
|---|---|
| `locales/<locale>.json` | the core, Studio and the chat |
| `plugins/<id>/locales/<locale>.json` | the texts of one plugin |
| `config/locales/<locale>.json` | your product's overrides. They win over both |

A catalog is read once per process. Restart after changing one.

### What this means for a plugin

A plugin's Studio texts (`name`, `description`, the `label` and `help` of settings) and the
messages it returns to people are keys of the plugin's own catalog:

- **Shipped plugins** are written in Portuguese and carry `locales/en.json` and `locales/es.json`.
- **A plugin written in English**, like the examples and the tutorial in this guide, shows its
  English text everywhere unless a catalog maps it. To translate it into Spanish, add
  `plugins/<id>/locales/es.json` with the English text as the key. Portuguese is the source language,
  so for `pt-BR` the only catalog that applies to an English key is the product's
  `config/locales/pt-BR.json`.
- **Text the model reads** (tool and parameter descriptions) is not translated. Write it in the
  language you test the agent in. Models handle English well.

Check what is translated and what is not before you promise a language: [../i18n.md](../i18n.md).
