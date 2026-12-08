# Prompts for AI coding agents

Ready-to-paste prompts for the work people ask a coding agent to do on this platform. Each one has
the same parts, so an agent (and you) can check the work:

| Part | What it gives |
|---|---|
| Goal | the outcome, in one paragraph |
| Inputs | `{{placeholders}}` you fill in before pasting |
| Context files | what the agent must read first |
| Constraints | the rules it must keep |
| Steps | the order of work |
| Acceptance | commands that must pass, and what they print |

| Prompt | Use it to |
|---|---|
| [install-locally.md](install-locally.md) | install and run AgentPress on an owner's computer and set it up for their business, from an empty folder (for non-technical owners) |
| [create-plugin.md](create-plugin.md) | add a plugin: a tool, a connector, a channel or a job |
| [create-blueprint.md](create-blueprint.md) | write a client as a blueprint, with its knowledge |
| [write-evals.md](write-evals.md) | write and validate an eval suite for a client or a plugin |
| [create-product.md](create-product.md) | start a product on the platform with its own identity and first client |
| [add-language.md](add-language.md) | add or complete a language catalog |
| [review-security.md](review-security.md) | review a change, a plugin or a deployment for security problems |
| [upgrade-platform.md](upgrade-platform.md) | take a new platform release into a product |

## How to use one

1. Open the file and copy the block under **Prompt**.
2. Replace every `{{like_this}}`. Leave none behind: an unfilled placeholder is an unanswered question.
3. Paste it into your coding agent, in a checkout of this repository (or of your product).
   `install-locally.md` is the exception: it starts in an empty folder.
4. Read the diff. Run the **Acceptance** commands yourself. The agent's word is not a test result.

The repository's own rules for agents are in [AGENTS.md](../AGENTS.md); every prompt tells the agent
to read it first. The prompts assume Postgres is running for `pnpm test`.

## Writing your own

Keep the parts above. State the acceptance as commands and expected output, not as adjectives. Name
the files to read: an agent that guesses the contract writes a plugin that fails the architecture test.
Say what the agent must not touch. Prompts are Markdown, so they are never in the production artifact
(`scripts/vercel/exclude.mjs`).
