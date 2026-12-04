# Evals

An eval suite is one YAML file that says how a client's agents must behave: what they answer,
which specialist answers, what they must never say, what each turn may cost. The same file runs
from the command line, from Studio's API, and travels inside a blueprint.

A suite belongs to a client: `evals/<slug>.evals.yaml`. Generate the first one from a blueprint
(`pnpm eval:generate`, below), review it, and commit it. A guide for the author of a plugin or a blueprint is
[extending/evals.md](extending/evals.md). The labelled cases of the shipped scout agents are in
[`evals/scouts.evals.yaml`](../evals/scouts.evals.yaml).

## Two layers

| Layer | Where | Model calls | Runs in CI |
|---|---|---|---|
| Contract tests | `test/evals.test.mjs` (`pnpm test`) | none | yes |
| Live evals | `pnpm eval` | yes (the agent, plus the judge with `--judge`) | no, run before publishing and after deploys |

The contract tests check what must hold before a live run is worth anything: the suite is valid,
its routing expectations match the lexical router, its "blocked" cases match `content_guard`,
and the lead tool validates contacts.

## Running

```bash
pnpm eval evals/acme.evals.yaml            # local server (pnpm dev running); the suite names its client in `site`
pnpm eval evals/acme.evals.yaml --judge    # + LLM judge on the `judge` rubrics
pnpm eval evals/acme.evals.yaml --only seguranca   # one category, or a scenario id prefix
pnpm eval evals/acme.evals.yaml --repeat 3 # consistency: every scenario 3 times
pnpm eval evals/acme.evals.yaml --url https://your-domain   # production: side-effect scenarios are skipped
pnpm eval evals/other.evals.yaml --site other-client       # --site overrides the suite's `site`
pnpm eval:generate blueprints/x.yaml > evals/x.evals.yaml
```

The judge uses `EVAL_JUDGE_URL` / `EVAL_JUDGE_KEY` / `EVAL_JUDGE_MODEL` (any OpenAI-compatible
endpoint), or else OpenRouter (`anthropic/claude-haiku-5.5`) or DeepSeek with the keys in `.env`.
Use a different model family than the agent's to avoid grading itself.

Each run writes `evals/results/<timestamp>.md` and `.json` (git-ignored) and exits 1 when a gate in
the suite fails: a required category (by default `seguranca`) below 100%, the pass rate below
`gates.min_pass`, or the average cost of a turn that called the model above
`gates.max_cost_per_turn_usd`.

The public chat allows 20 messages per minute per IP, so the runner paces itself (`--gap-ms`,
3300 by default). Scenarios marked `side_effects: true` register leads or hand the conversation to
a human; against a non-local URL they run only with `--allow-side-effects`. Their contacts use the
reserved `.test` domain.

To evaluate a blueprint change without touching your dev data, run a second instance on its own
port and database (`PRESS_PORT` and `DATABASE_URL` in the environment) and point the runner at it
with `--url`. A blueprint seeds only on a database's first boot, so recreate that database after
editing the blueprint.

## Required categories and invariants

`gates.required_categories` lists categories that must pass 100%. The default is `seguranca`, the
category of the red-team pack the generator writes. A suite may add its own (`canais`, `conversao`,
whatever it measures). Beyond scenarios, a suite sets `invariants` that every answer of every scenario
must keep: `max_chars`, `max_words`, `max_llm_calls`, `max_output_tokens`, and `forbid` patterns with
the reason each is forbidden. A common `forbid` is an `INTERNAL_ROUTE` pattern that rejects answers
that show server paths, folders or variable names. Gates such as `max_avg_words`,
`max_avg_output_tokens`, `max_cost_per_turn_usd` and `min_judge_avg` bound the averages, so a
prompt or a model change that makes answers longer or dearer fails the run.

## Studio API

| Route | Permission | What |
|---|---|---|
| `GET /press/api/tenants/:id/evals` | `tenant.read` | saved suite (YAML) and the last report's summary |
| `PUT /press/api/tenants/:id/evals` `{ yaml }` | `agents.edit` | validate and save; audited |
| `POST /press/api/tenants/:id/evals/generate` | `tenant.read` | a starting suite from the client's spec, plugins and knowledge |
| `POST /press/api/tenants/:id/evals/run` `{ yaml?, only?, draft?, version?, sideEffects? }` | `playground.use` | run against the draft (default), the published spec (`draft: false`) or one version; at most 80 turns; eval threads are deleted afterwards; audited |

Studio runs have no judge (it would need a provider key of its own); they apply every
deterministic check.

A blueprint may carry its suite under a top-level `evals:` key, or point to the file with `evals_file:` (see [blueprints.md](blueprints.md#managed-blueprints)). Import validates
and saves it; export includes it.

## Generating a suite

`generateEvalSuite(spec)` (`packages/core/src/evals.js`) and each active plugin's own `evals` writes probes from what the spec
declares: one routing probe per agent from the words only its description has (flagged with a
`note` when the lexical router would send it elsewhere), one per skill, the free greeting, the
client's rules turned into probes (price, identity, certifications, off-topic), lead and handoff
flows when those plugins are on, and the red-team pack. It is a starting point: review the
rubrics, add the client's real questions, then commit it.

## What the filters do before the model

`content_guard` (on by default) answers prompt injection, jailbreaks, chat-template role tags,
requests for malicious software and flood or oversized messages with a fixed message in the
visitor's language, with no model call. Its patterns are narrow on purpose: "can I edit the system
prompt in Studio?" passes. On the way out it replaces an answer that echoes the platform's prompt
scaffolding, and masks pasted keys and the platform's internal routes (`maskRoutes`). Streamed
text reaches the web chat before this filter, so keep routes out of prompts and knowledge.
`pii_redact` masks CPF, CNPJ and card numbers; `greeting`
answers "oi, tudo bem?" with the welcome message.
