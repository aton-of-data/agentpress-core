# agentpress-core

Create and manage agentic admin panels (Studio, chat, plugins) on the AgentPress platform.

Online in one command (from an empty folder; you only confirm the Vercel login in the browser):

```bash
npx agentpress-core setup
```

It creates the project, the Vercel project, the Neon database and the keys, publishes, and prints the
Studio first-access link. Run it again to resume. To work locally instead:

```bash
npx agentpress-core new my-app
cd my-app                # `new` already ran pnpm install, unless you passed --no-install
agentpress doctor        # or: npx agentpress-core doctor
pnpm dev                 # Studio at /press/studio/, chat at /c/<slug>
```

`new` asks for the folder, name, language, plugin preset, AI provider and time zone when you
are in a terminal, or takes flags (`--yes` never asks). It never asks for or prints an API key:
it writes `.env` with the key variable's name left empty for you to fill.

Inside a project: `plugin` (new, `install` from a folder or .tgz, `list`), `add`, `blueprint`, `eval`, `check`,
`license`, `db status`, `upgrade --check`, `doctor`, `dev`, `start`, `info`. `completion bash|zsh` prints a shell completion script.
Run `agentpress help` or `agentpress help <command>`. Full reference: `docs/cli.md`.

The project ships `AGENTS.md` and skills in `.claude/` for coding agents: open the folder in
Claude Code, Cursor or Codex and ask it to set the assistant up for your business.
An index of the documentation for language models is at
https://aton-of-data.github.io/agentpress-core/llms.txt.

Requires Node 22.19+ and Postgres with pgvector (Docker is the easy way). Apache-2.0.
