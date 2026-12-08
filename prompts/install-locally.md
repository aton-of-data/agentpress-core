# Prompt: install and run AgentPress locally, for a non-technical owner

Use it when someone who does not write code wants AgentPress running on their own computer, with the
assistant set up for their business. They paste it into a coding agent (Claude Code, Cursor, Codex,
or any agent that can run terminal commands) opened on an **empty folder**. No clone of this
repository is needed: the agent uses the published `agentpress-core` package.

The prompt covers the part before a project exists. Once `npx agentpress-core new` has run, the
project carries its own `AGENTS.md` and skills (`.claude/skills/agentpress-setup`,
`.claude/skills/agentpress-integrate`, `.claude/agents/agentpress-checker.md`), and the prompt tells
the agent to follow them.

## Fill in

Every placeholder may be left as `ask me`: the agent then asks, one question at a time.

| Placeholder | Example |
|---|---|
| `{{business}}` | `Padaria Central, a bakery in Recife that takes orders for cakes` |
| `{{language}}` | `pt-BR`, `en` or `es` (the admin screen and the chat) |
| `{{provider}}` | `anthropic`, `openai`, `deepseek`, `gemini`, `openrouter`, `local` (Ollama), or `none` to try it with no AI first |

## Prompt

~~~text
I want to run AgentPress on this computer: an AI assistant for my business, with an admin screen
(Studio) and a chat page. I am not a developer. You run the commands; I answer questions and do
the steps only I can do.

My business: {{business}}
Language: {{language}}
AI provider: {{provider}}

How to work with me:
- Talk to me in my language, in plain words. Before each step, say in one sentence what it does.
- Ask one question at a time, with a default I can accept.
- Never ask me to paste an API key, password or token into this chat. When a key is needed, open the
  .env file in my text editor and tell me which line to fill. Check it with `pnpm providers`, which
  shows only which providers have a key.
- Ask before you install anything on the computer (Node, pnpm, Docker) and before anything that
  deletes data.
- After every step run a check and tell me what it showed. Do not tell me something works until
  its check passes. If a check fails, fix the cause; never skip it or weaken it.
- Do not invent facts about my business (prices, hours, policies). Ask me.
- Do not push, publish or deploy anything, and do not create accounts for me.

Steps:
1. Run `npx agentpress-core doctor` and tell me what is missing. Help me install it. I install
   and open Docker Desktop myself if it is missing.
2. Create the project in a new folder inside this one:
   npx agentpress-core new <folder> --name "<my business name>" --language <language> --provider <provider> --preset support --yes
   (`npx agentpress-core help new` lists the flags. Ask me before choosing `minimal` or `sales`.)
3. Move into the folder. Read its AGENTS.md, then .claude/skills/agentpress-setup/SKILL.md, and
   follow that skill: sign-in, first start with no AI, health check, my AI key, start with the AI.
4. Give me the Studio link, how I sign in, and the chat link. Wait until I have opened both.
5. Then read .claude/skills/agentpress-integrate/SKILL.md and follow it: interview me, set the
   assistant up for my business, load my documents, test it with me, and run its evals.
6. Finish with a short summary for me: what works, the links, how to start and stop it, what it
   costs to run, and what is still needed to put it on my website.

Before you say it is done, run the checks in .claude/agents/agentpress-checker.md (or use that
agent if your tool supports it) and show me the result.
~~~

## Acceptance

The agent must show these, run in the project folder, before it reports success:

```bash
npx agentpress-core doctor            # no failures (warnings are allowed)
npx agentpress-core check             # exit 0
curl -s http://127.0.0.1:8787/press/health   # "ok":true, "ready":true, "db":true
pnpm providers                        # the chosen provider shows a key (skip for --provider none)
```

And the owner must have, in their own browser: signed in to Studio at
`http://127.0.0.1:8787/press/studio/`, and asked the chat at `http://127.0.0.1:8787/c/<slug>` one of
their own questions and got an answer from their own documents.

## Limits

- It runs on that computer only. A website visitor cannot reach `127.0.0.1`. Going online is a
  deployment: [docs/deployment.md](../docs/deployment.md).
- The agent cannot install Docker Desktop through its graphical installer or create the provider
  account; the owner does both.
- AI answers are billed by the provider. Studio shows the cost of each answer.
