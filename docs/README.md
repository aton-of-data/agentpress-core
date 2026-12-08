# AgentPress Core documentation

The documentation follows the [Diátaxis](https://diataxis.fr/) model. Each page has one job:

| You want to | Read | Kind of page |
|---|---|---|
| learn by doing, from zero | [Tutorials](#tutorials) | steps with a result |
| get one task done | [How-to guides](#how-to-guides) | steps for a goal |
| look something up | [Reference](#reference) | facts, no story |
| understand why it works this way | [Explanation](#explanation) | background and design |

Not a developer? [ai-assisted-setup.md](ai-assisted-setup.md) has a coding agent install it and set it up for you,
and [studio-guide.md](https://github.com/aton-of-data/agentpress-core/blob/main/docs/studio-guide.md) shows every Studio screen with a picture.

Em português: [pt-BR/README.md](https://github.com/aton-of-data/agentpress-core/blob/main/docs/pt-BR/README.md) · En español: [es/README.md](https://github.com/aton-of-data/agentpress-core/blob/main/docs/es/README.md)
If you are new, do the four tutorials in order. If you are building a product on the platform, read
[product.md](product.md) next.

One page, [multisite.md](multisite.md), is written in Portuguese. Studio and the chat ship in
Portuguese, English and Spanish. The pages for people who run AgentPress (the Studio guide, the first
tutorial and the AI-assisted setup) are also in [Portuguese](https://github.com/aton-of-data/agentpress-core/blob/main/docs/pt-BR/README.md) and [Spanish](https://github.com/aton-of-data/agentpress-core/blob/main/docs/es/README.md);
the developer and reference pages are in English.

## Tutorials

Run them in order. Each lists its prerequisites, exact commands, what you should see, and what to do
when it fails.

| Page | You will |
|---|---|
| [1. Your first run](tutorials/01-first-run.md) | clone the repository, start the platform with no model key, sign in to Studio, and chat with the sample client |
| [2. Your first plugin](tutorials/02-first-plugin.md) | create a plugin with one tool, test it, and turn it on for a client |
| [3. Your first blueprint](tutorials/03-first-blueprint.md) | write a client as YAML, import and export it, and generate an eval suite |
| [4. Run it in Docker](tutorials/04-deploy-docker.md) | build the image, start it with compose, check health, back up and restore |
| [Your first plugin, with a stored counter](extending/first-plugin.md) | a second plugin walkthrough: settings, a permission and a test through the registry |

## How-to guides

### Build on the platform

| Page | Task |
|---|---|
| [extending/README.md](extending/README.md) | choose the extension point that fits your need: plugin, blueprint, eval suite or theme |
| [ai-assisted-setup.md](ai-assisted-setup.md) | have a coding agent install AgentPress locally and set it up for a business owner who does not write code |
| [product.md](product.md) | create a product on the platform, from the generator to a first agent in production |
| [extending/blueprint.md](extending/blueprint.md) | write a blueprint that holds up |
| [extending/channel.md](extending/channel.md) | add a channel: a place where customers write |
| [extending/external-account.md](extending/external-account.md) | connect a person's own tool with OAuth |
| [extending/knowledge-connector.md](extending/knowledge-connector.md) | answer from an index you already have |
| [extending/scheduled-agent.md](extending/scheduled-agent.md) | build an agent that looks for work on a schedule |
| [extending/evals.md](extending/evals.md) | write evals for a plugin or a blueprint |
| [extending/theming-and-languages.md](extending/theming-and-languages.md) | change the look of a client and the language of its texts |
| [extending/publishing-a-plugin.md](extending/publishing-a-plugin.md) | prepare a plugin so others can find, read and copy it |

### Run it

| Page | Task |
|---|---|
| [deployment.md](deployment.md) | deploy for real clients: checklist, proxy, backups, tuning, Docker, Vercel with Neon |
| [studio-guide.md](https://github.com/aton-of-data/agentpress-core/blob/main/docs/studio-guide.md) | find your way in Studio: every screen, with a picture and what you do there (also in [Português](https://github.com/aton-of-data/agentpress-core/blob/main/docs/pt-BR/studio-guide.md) and [Español](https://github.com/aton-of-data/agentpress-core/blob/main/docs/es/studio-guide.md)) |
| [studio.md](studio.md) | run clients day to day: roles, versions and review, inbox, board, costs, emergency stop |
| [bun.md](bun.md) | use Bun for the tooling, and what it cannot do yet |

## Reference

Facts you look up. They do not teach.

| Page | Holds |
|---|---|
| [reference/README.md](reference/README.md) | the index of the reference section |
| [reference/configuration.md](reference/configuration.md) | environment variables, config files and defaults |
| [reference/http-api.md](reference/http-api.md) | the HTTP routes, with authentication and errors |
| [reference/openapi.yaml](reference/openapi.yaml) | the same API as an OpenAPI file |
| [cli.md](cli.md) | the `agentpress-core` command and the project commands |
| [blueprints.md](blueprints.md) | the blueprint format, its keys, the rules the importer enforces and retired keys |
| [plugins.md](plugins.md) | the plugin SDK: definition fields, tool context, permissions, hooks, settings |
| [evals.md](evals.md) | the eval suite format, the runner, gates, and retrieval evals with chunk drift |
| [i18n.md](i18n.md) | languages, catalogs, who reads which language, and how to add one |
| [observability.md](observability.md) | what is recorded in a trace, where, the privacy settings, alerts and the HTTP API |
| [enterprise.md](enterprise.md) | the Enterprise edition: features, setup, the support agreement, how to buy, limits |
| [stability.md](stability.md) | what a product may rely on, how breaking changes are announced, the known limits |

## Explanation

Why the platform is built the way it is.

| Page | Explains |
|---|---|
| [architecture.md](architecture.md) | the system context, modules, a chat turn, isolation, policy, plugin lifecycle, releases, boot and edition checks, with diagrams |
| [system.md](system.md) | the process, the production artifact, the request path and how a client is added |
| [security.md](security.md) | trust boundaries, what the core enforces, what the operator must provide, known gaps |
| [knowledge.md](knowledge.md) | how knowledge works: collections, connectors, agent sources and the assistant. It also lists the API |
| [scouts.md](scouts.md) | the two scout agents, and the pattern they share |
| [multisite.md](multisite.md) | a design proposal for networks of clients, in Portuguese. Part of it exists in the code |

## Project

How the project is run, licensed and released.

| Page | Holds |
|---|---|
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | how to contribute: setup, the boundaries, commit rules |
| [../GOVERNANCE.md](../GOVERNANCE.md) | who decides, and how |
| [../SECURITY.md](../SECURITY.md) | how to report a vulnerability. Do not open a public issue for one |
| [../SUPPORT.md](../SUPPORT.md) | where to ask for help |
| [../TRADEMARK.md](../TRADEMARK.md) | what the name and logo may be used for |
| [open-source.md](open-source.md) | how the project is published, governed and paid for, and the work left |
| [editions.md](editions.md) | the Community (free) and Enterprise editions, licence keys and what a cap does |
| [release-audit.md](release-audit.md) | the audit of version 1.0.0: licences, secrets, personal data, a fresh copy and links, with open items |
| [decisions/README.md](decisions/README.md) | the architecture decision records |
| [../RELEASING.md](../RELEASING.md) | how a release is made |
| [../ROADMAP.md](../ROADMAP.md) | what is planned |
| [../CHANGELOG.md](../CHANGELOG.md) | what changed in each release |

## Other places

- [../README.md](../README.md): the project overview and quick start.
- [../AGENTS.md](../AGENTS.md): rules for AI coding agents working in this repository.
- [../prompts/README.md](../prompts/README.md): ready-made task prompts for those agents.
- [ai-assisted-setup.md](ai-assisted-setup.md): the skills and agent every generated project ships for coding agents.
- [../examples/plugins/README.md](../examples/plugins/README.md): example plugins with tests.
