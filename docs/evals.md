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
| Retrieval evals | `pnpm eval:retrieval` | none | yes, against a database with the client's knowledge |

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

## Retrieval evals and chunk drift

A conversation suite tells you the agent answered well. A retrieval suite tells you the search
found the right passage, before any model reads it. It is built on
[`retrieval-eval`](https://www.npmjs.com/package/retrieval-eval): deterministic metrics
(`recall@k`, `precision@k`, `ndcg@k`, `mrr@k`, `map@k`, `hit_rate@k`), no model call, no key.

**The problem it guards against.** A relevance label says "for this question, this chunk is
relevant". If the label stored a position or a random row id, every change of chunk size,
overlap or document text would quietly move the chunks while the labels stayed. The metrics
would keep computing against ground truth that is partly gone, and a better chunker could score
worse.

**How the platform prevents it.**

- Every knowledge chunk has a content-addressed id, `c1:<32 hex>`, computed from the document's
  address, its revision, the chunk's position, its normalized text and the chunker fingerprint
  (`press-md/1/<size>/<overlap>`). Search hits carry it as `chunkId`, with `docUri`.
- A label stores that id, the hash of the text and the text itself.
- `check` classifies every label against the live corpus **before** it scores anything:

| Status | Meaning | `--fix` |
|---|---|---|
| `VALID` | the chunk is still there | kept |
| `RE_ANCHORABLE` | the same text has a new id (an edit elsewhere in the document, or a round trip of the chunk size) | re-anchored |
| `MERGED` | the text is now inside a bigger chunk | re-anchored; labels of one query that land on the same chunk become one, with the highest relevance |
| `SPLIT` | the text now spans two or more chunks | left for a person |
| `ORPHANED` | the text or the document is gone | left for a person |

Any label that is not `VALID` makes the verdict `FAIL` (raise the tolerance with `--max-drift
0.05`). A score over drifted labels is never reported as a pass.

### The judgment file

`evals/<slug>.judgments.jsonl`, one label per line, in the retrieval-eval format:

```json
{"query_id":"ship","query":"shipping policy","doc_uri":"kb:help/Policies","chunk_id":"c1:…","text_sha":"t1:…","chunk_text":"…","relevance":2,"stratum":"logistics","labeled_by":"human"}
```

`doc_uri` is the document's URL when it came from one, else `kb:<collection>/<title>`.
`relevance` is graded: 0 not relevant, 1 partly, 2 relevant, 3 the best answer. `stratum` is a
query class; scores are reported per stratum, so one broken class cannot hide in the average.

### Running

```bash
pnpm dev                                                       # the server, with the client's knowledge loaded
pnpm eval:retrieval label queries.txt --site acme > evals/acme.judgments.jsonl
# edit relevance on each line: the candidates arrive with relevance 0
pnpm eval:retrieval check evals/acme.judgments.jsonl --site acme --gate recall@5:0.8 --gate worst-stratum:recall@5:0.6
pnpm eval:retrieval check evals/acme.judgments.jsonl --site acme --drift-only    # CI after a chunking change
pnpm eval:retrieval check evals/acme.judgments.jsonl --site acme --fix           # rewrite the file with re-anchored labels
pnpm eval:retrieval check evals/acme.judgments.jsonl --site acme --save-baseline evals/acme.retrieval-baseline.json
pnpm eval:retrieval check evals/acme.judgments.jsonl --site acme --baseline evals/acme.retrieval-baseline.json --gate recall@5:-0.02
pnpm eval:retrieval corpus --site acme > corpus.json           # the live corpus, for `npx retrieval-eval drift`
```

`queries.txt` holds one question per line, or JSONL lines `{ "id", "query", "stratum" }`. The
command uses the admin token (`--token`, `PRESS_ADMIN_TOKEN` or `data/admin-token.txt`) and the
Studio API, so it searches the same sources as the agents, connectors included. `--sources a,b`
narrows it to collections or `plugin:<id>` sources. External connectors have no chunks of ours:
label them at document level (leave `chunk_id` out; `doc_uri` is the hit's URL).

Gates: `recall@5:0.8` (floor), `recall@5:-0.02` (largest drop against `--baseline`),
`worst-stratum:recall@5:0.7` (floor on the weakest query class). Reports are written to
`evals/results/retrieval-<slug>-<time>.json` in the retrieval-eval report format. Exit code 0 on
`PASS`, 1 on `FAIL` or `INDETERMINATE`.

**When to run it.** After changing a collection's chunk size or overlap, after editing or
re-importing documents, after changing the embedding model, and in CI before a deploy. When the
splitting rules of `chunkText` (`packages/core/src/ingest.js`) change, bump `CHUNKER_VERSION` in
`packages/core/src/retrieval.js` in the same change: every label then shows up as drift instead of
silently pointing at a different text.

Studio API, behind `tenant.read`:

| Route | Body | Returns |
|---|---|---|
| `GET /tenants/:id/knowledge/corpus?collections=a,b` | | `{ corpus_fingerprint, chunks: [{ chunk_id, doc_uri, doc_revision, ordinal, text, text_sha }] }` |
| `POST /tenants/:id/knowledge/retrieval/candidates` | `{ queries: [string \| { id, query, stratum }], k?, sources? }` | `{ judgments, jsonl }` |
| `POST /tenants/:id/knowledge/retrieval/check` | `{ judgments: jsonl \| [...], k?, gates?, baseline?, fix?, score?, maxDrift?, sources?, collections? }` | `{ status, reasons, drift: { before, after, findings }, judgments, reanchored, needsReview, report, gates, issues }` |

`check` never writes the labels: with `fix: true` it returns the repaired set for you to save.
