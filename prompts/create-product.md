# Prompt: create a product

Use it to start a new product on this platform: its own identity, first client and language, in a new
repository. The agent works in the new folder and never changes the platform paths.

## Fill in

| Placeholder | Example |
|---|---|
| `{{product_dir}}` | `../acme-agents` |
| `{{product_name}}` | `Acme Agents` |
| `{{product_slug}}` | `acme` (the slug of the product's own client; `[a-z0-9-]`) |
| `{{language}}` | `pt-BR`, `en` or `es` |
| `{{first_client}}` | "Acme's customer support: orders, delivery, returns" |
| `{{brand}}` | "accent #0a7cff, light mode, logo at https://acme.example.com/logo.png" |

## Prompt

~~~text
Create a product called "{{product_name}}" (slug {{product_slug}}, language {{language}}) in {{product_dir}},
with its first client: {{first_client}}. Brand: {{brand}}.

Read first (in the platform checkout):
1. AGENTS.md
2. docs/product.md (platform vs product paths, identity, updates, checklist) and docs/cli.md (the `new` command)
3. docs/stability.md (what the product may depend on)

Constraints:
- Create the folder with the generator, not by copying files by hand:
  npx agentpress-core new {{product_dir}}   (see docs/cli.md for its flags; name, slug and language are required inputs)
  From a clone of this repository the equivalent is:
  pnpm create:product {{product_dir}} --name "{{product_name}}" --slug {{product_slug}} --language {{language}}
- Platform paths are read-only in the product: packages/core, apps/studio, apps/web, profiles/press,
  scripts, test, config/providers.yaml, shipped plugins. Change a client through its blueprint and theme.
- config/product.yaml has the keys name, home, service, language and, optionally, timezone. Do not add others.
- The first client is blueprints/{{product_slug}}.yaml, format: 1, written as in prompts/create-blueprint.md.
- Plugins of the product go in plugins/<id>/ and follow prompts/create-plugin.md.
- No secrets in any file. .env is created by `pnpm dev` from .env.example and is never committed.
- Do not initialise git remotes, push, or publish anything.

Steps:
1. Run the generator and read the README it wrote.
2. Fill config/product.yaml and check it matches the inputs.
3. Write the first client's blueprint and an eval suite (prompts/write-evals.md).
4. Set the theme from {{brand}}.
5. Write the product's own README: what it is, how to run it, where its clients and plugins are.
6. git init and make one commit with a Conventional Commit title (no co-author trailer).

Do not say it is done until the acceptance commands pass in {{product_dir}}.
~~~

## Acceptance

```bash
cd {{product_dir}}
pnpm install --frozen-lockfile
pnpm check && pnpm test        # needs Postgres: docker compose up -d postgres
pnpm dump-config               # prints the resolved composition (needs DATABASE_URL, which `pnpm dev` puts in .env)
git log --oneline              # one Conventional Commit
```

Then `pnpm dev`: it creates `.env`, starts Postgres and prints the Studio URL and the first admin token.
Open the chat at `/c/{{product_slug}}`. Before real clients, work through the checklist at the end of
[docs/product.md](../docs/product.md#checklist-before-real-clients).
