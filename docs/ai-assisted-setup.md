# Set up AgentPress with an AI coding agent

This guide is for a business owner who does not write code, or for whoever helps them. A coding
agent (Claude Code, Cursor, Codex, or another agent that runs terminal commands) installs
AgentPress on the owner's computer, starts it, and sets the assistant up for their business. The
owner answers questions and does the few steps only they can do.

It uses the published package `agentpress-core` through `npx`. No clone of this repository is needed.

Other languages: [Português](https://github.com/aton-of-data/agentpress-core/blob/main/docs/pt-BR/ai-assisted-setup.md) · [Español](https://github.com/aton-of-data/agentpress-core/blob/main/docs/es/ai-assisted-setup.md)

## What you need

- A Mac, Linux or Windows (with WSL) computer with about 2 GB of free disk.
- A coding agent that can run commands in a folder.
- Docker Desktop, installed and open. The agent can tell you how; it cannot click through the installer.
- Optional: an account and API key at one AI provider (Anthropic, OpenAI, DeepSeek, Google Gemini or
  OpenRouter), or Ollama on the same computer. Without one, AgentPress runs offline and answers by
  quoting your documents.

## 1. Paste the prompt

1. Create an empty folder and open it in your coding agent.
2. Open [prompts/install-locally.md](../prompts/install-locally.md), copy the block under **Prompt**,
   fill in your business, language and provider (or leave `ask me`), and paste it.
3. Answer the agent's questions. When it needs your AI key, it opens the `.env` file in your text
   editor and tells you which line to fill. Do not paste the key into the chat.

The agent checks the computer, creates the project with `npx agentpress-core new`, starts it, and
gives you two links:

- Studio, the admin screen: `http://127.0.0.1:8787/press/studio/`
- your chat page: `http://127.0.0.1:8787/c/<slug>`

What each Studio screen does, with pictures: [studio-guide.md](https://github.com/aton-of-data/agentpress-core/blob/main/docs/studio-guide.md).

## 2. What the project gives the agent

Every project made by `agentpress-core new` contains instructions for coding agents, so a new
conversation in that folder picks up where the last one stopped:

| File | For |
|---|---|
| `AGENTS.md` | the rules and commands of the project. Read by Codex, Cursor and most other agents |
| `CLAUDE.md` | one line, `@AGENTS.md`, so Claude Code reads the same rules |
| `.claude/skills/agentpress-setup/SKILL.md` | install, start, stop, add the AI key, repair |
| `.claude/skills/agentpress-integrate/SKILL.md` | interview the owner, write the client's blueprint, load documents, turn on plugins, run evals, explain how to put the chat on a website |
| `.claude/agents/agentpress-checker.md` | a read-only agent that runs every check and reports in plain words |

The skills use the [Agent Skills](https://agentskills.io) format: a `SKILL.md` with a `name` and a
`description` that says when to use it. Claude Code loads `.claude/skills/` and `.claude/agents/`
on its own. Other agents are pointed at the same files by `AGENTS.md`.

After the first setup, you can ask the agent things like "add our price list", "make it more
formal", "send leads to the board" or "it does not open any more". The matching skill tells it how.

## 3. The rules the agent follows

The skills and the prompt hold the agent to these. If it does not keep one, stop it and say so.

- It never asks for a key, password or token in the chat, never prints `.env`, never commits it.
- It asks before installing software on the computer and before deleting data.
- It runs a check after each step and shows you the result. It does not say "done" without one.
- It does not invent business facts. Prices, hours and policies come from you or your documents.
- It changes your assistant through `blueprints/<slug>.yaml` and Studio, never the platform code.
- It does not push, publish, deploy or create accounts for you.

## Limits

- The project runs on the computer where it was installed. Website visitors cannot reach
  `127.0.0.1`. Putting the chat on a website needs a deployment with a public HTTPS address
  ([deployment.md](deployment.md)). Once deployed, the chat page at `/c/<slug>` can be linked or
  embedded in an `<iframe>`; Studio cannot be embedded.
- The Community edition allows up to 3 projects and 10 agents ([editions.md](editions.md)).
- The agent's work is as good as its checks. Read what it reports, and try the chat yourself with
  your customers' real questions before you rely on it.
- Agents other than Claude Code do not run `.claude/agents/agentpress-checker.md` as a separate
  agent; they read it and run the same commands themselves.

## For developers

The kit lives in this repository at `.claude/skills/` and `.claude/agents/`, and is copied into
every product by `scripts/create.mjs` (and so into the npm package's template). `AGENTS.md` and
`CLAUDE.md` of a product are written by `agentsMd()` in the same file. `test/create.test.mjs`
checks that each skill has valid frontmatter and that every path `AGENTS.md` names exists. These
files are Markdown in agent folders, so they are never in the production artifact
(`scripts/vercel/exclude.mjs`) or the Docker image (`.dockerignore`).
