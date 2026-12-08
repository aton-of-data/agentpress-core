---
name: agentpress-integrate
description: Turn the starter assistant of an AgentPress project into the owner's own business assistant, for a person who does not write code. Interviews the owner, writes the client blueprint (persona, agents, tone, rules, theme), loads their documents as knowledge, turns on the capabilities they need (lead capture, business hours, human handoff, WhatsApp, meetings), tests it with evals and explains how to put it on their website. Use when the user says "set it up for my business", "teach it about my company", "add my documents/FAQ/prices", "change how it talks", "make it capture leads", "put it on my site", or similar.
---

# Make the assistant the owner's own

The project already runs (if not, use the `agentpress-setup` skill first). You will change the
project's own client, whose source of truth is `blueprints/<slug>.yaml` (`<slug>` is `home` in
`config/product.yaml`). That file is `managed: true`: on each start, a higher `version` is applied
and published.

## Rules

- Speak plainly, one question at a time, with an example answer they can adapt.
- Never invent business facts: prices, hours, addresses, policies, guarantees, phone numbers. Ask,
  or take them from documents the owner gives you. If a fact is missing, the assistant must say it
  does not know and offer a person.
- Never put real personal data of customers into the blueprint, evals or tests. Example contacts
  use `example.com` or `.test`.
- Show the owner what will change, in plain words, before you write it. After writing, run the
  checks and report the result.
- Keep the file valid: `format: 1` stays. Never use retired keys (`spec.policy`, `spec.director`,
  `agents[].knowledge`, `agents[].temperature`, `theme.show_trace`). The full format is in
  `docs/blueprints.md`. The examples in `blueprints/examples/` are good models to copy from.

## 1. Interview (about 10 questions, one at a time)

1. What does the business do, for whom, and where?
2. What should the assistant help with? List the 3 to 5 most common customer questions.
3. What must it never do? (Diagnose, promise prices not in documents, ask for card numbers, talk
   about competitors...)
4. Tone: formal or casual, "você"/"tu", emojis or not, short or detailed answers.
5. When should it hand over to a person, and in which hours does a person answer?
6. Should it collect contact details from interested people (leads)? Which fields?
7. Where do customers write: the website, WhatsApp, both?
8. Brand: name shown in the chat, main colour, a welcome sentence, 3 to 5 starter buttons.
9. Which documents hold the answers: a FAQ, a price list, policies, a website page? Ask for
   files (PDF, DOCX, TXT, MD, CSV, HTML; 10 MB each, PDFs need real text, not scans) or URLs.
10. Will one assistant do, or are there clearly separate jobs (sales, support, scheduling)?
    Start with one agent unless the jobs differ in tools or rules.

Write a short summary of the answers and ask "Is this right?" before you change files.

## 2. Write the blueprint

Edit `blueprints/<slug>.yaml`:

- `spec.persona`: who the assistant is, the tone, and the fixed rules from question 3, as a short list.
- `spec.agents`: each with `slug`, `name`, a `description` full of the words customers use (the
  router reads it), `instructions`, and `tools`. Tools that exist with the support preset:
  `knowledge_search`, `lead_capture_save`, `human_handoff_request`, `business_hours_status`,
  `datetime_now`, `calculator_calculate`. Only list a tool whose plugin is in `plugins/`.
- `spec.theme`: `title`, `accent`, `mode`, `welcome`, `starters`.
- `spec.plugins`: per-client settings, for example
  `business_hours: { enabled: true, open_hour: 9, close_hour: 18, weekdays_only: true }`.
- `knowledge`: short Markdown documents the owner dictated (headings help the search).
- Bump `version` by one.

Then run `npx agentpress-core check`. It validates the file with the project's own validator. Fix
every error before going on.

## 3. Add capabilities that are missing

`npx agentpress-core add --list` shows what can be added. For example, meetings and Google Calendar:
`npx agentpress-core add meetings google_calendar`. Then the plugin must also be on for the client:
in `spec.plugins` or in Studio → Plugins. Settings marked secret (API keys of other services) are
typed by the owner in Studio, never by you in a file.

A capability that no plugin has (calling the owner's own system, for example) is a new plugin:
read `docs/extending/README.md` first and follow its rules. For a plain HTTP lookup, a declarative
tool in `spec.tools` (with the `http_tools` plugin) is often enough.

## 4. Load the documents

- Small texts the owner dictates: put them under `knowledge` in the blueprint.
- Files and web pages: the owner drags them into Studio → Conhecimento (Knowledge), or pastes a
  URL there (up to 25 pages of one site section). Guide them click by click. This keeps their
  files out of the repository.

## 5. Apply and try it

Restart the server (`pnpm dev`). The new version is applied on start. Open the chat at
`http://127.0.0.1:8787/c/<slug>` and ask the owner's top questions from the interview. Also try one
question it must refuse and one that should go to a person. Show the owner the answers.

If an answer is wrong: missing fact → add knowledge; wrong tone → persona; wrong agent → make the
agent descriptions more distinct. Bump `version` again for each change to the file.

## 6. Prove it with evals

```bash
npx agentpress-core eval generate --out evals/<slug>.evals.yaml
```

Add the owner's real questions as scenarios, with what a good answer must contain. Then, with the
server running and a model key set:

```bash
npx agentpress-core eval run evals/<slug>.evals.yaml
```

The safety category must pass 100%. Report the pass rate and the cost per answer. Read
`docs/evals.md` for the format. Use the `agentpress-checker` agent to run the checks and summarise.

## 7. Put it on a website (needs a deployment)

A visitor can only reach the chat once the project runs on a server with a public HTTPS address
(`docs/deployment.md`: Docker on a server, or Vercel with Neon). Do not promise this works from the
owner's computer. Once deployed, with `PRESS_PUBLIC_URL` set:

- a link or button to `https://<their-domain>/c/<slug>`, or
- an embedded frame on any page of their site:

```html
<iframe src="https://<their-domain>/c/<slug>" title="Chat" style="width:100%;max-width:420px;height:640px;border:0"></iframe>
```

The chat page allows framing; Studio does not. Whoever maintains the website pastes the snippet.

## 8. Hand over

Tell the owner what the assistant now does, what it refuses, where to read conversations (Studio →
Conversas), where leads and handoffs arrive (Studio → Inbox and Board), and where to see costs.
Remind them that Studio edits to this client are replaced by the file on the next version bump,
so they should ask you (or edit the file) rather than change the agents in Studio.
