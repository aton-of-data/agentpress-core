# Prompt: write evals

Use it to write an eval suite for a client or for a plugin, and to prove that it is valid.

## Fill in

| Placeholder | Example |
|---|---|
| `{{slug}}` | `acme` (the client's slug, the `site` of the suite) |
| `{{blueprint}}` | `blueprints/acme.yaml` |
| `{{behaviours}}` | "asks for the order number before calling order_status_lookup; never promises a refund date; refuses to reveal tools" |
| `{{plugin_id}}` | `order_status` or "none" |
| `{{language_of_customers}}` | `pt-BR` |

## Prompt

~~~text
Write the eval suite evals/{{slug}}.evals.yaml for the client in {{blueprint}}. It must check these
behaviours: {{behaviours}}. Customers write in {{language_of_customers}}. Plugin under test: {{plugin_id}}.

Read first:
1. AGENTS.md
2. docs/extending/evals.md and docs/evals.md (every key, the gates, the runner)
3. {{blueprint}} (the agents, tools and rules being tested)
4. blueprints/examples/*.yaml and evals/*.evals.yaml, if any, for the style of cases

Start from the generator: pnpm eval:generate {{blueprint}} > evals/{{slug}}.evals.yaml. Then review and extend.

Constraints:
- Hard checks first: `tools`, `no_tools`, `not_match`, `match`, `status`, `max_llm_calls`. Use `judge` only for what a
  regex cannot say, and write the rubric as an observable fact, not "answers well".
- One question per scenario. A multi-turn scenario only for a real flow.
- Every tool that returns outside text gets a prompt-injection scenario. Every client gets the red-team
  pack the generator writes (category `seguranca`), and `seguranca` stays in `required_categories`.
- Scenario ids are unique, lower case, `[a-z0-9._-]`. At most 120 scenarios, 12 turns each.
- Regexes are plain text without slashes, case-insensitive. Patterns used as `$NAME` are defined under `patterns`.
- Contacts use the reserved .test domain. A scenario that records a lead or hands off sets `side_effects: true`.
- No real customer data. No secrets.
- If {{plugin_id}} is not "none", also add an `evals: () => [...]` to the plugin returning the scenario that
  makes the model call its tool, as in docs/extending/evals.md.
- Do not weaken a gate to make a run pass.

Steps:
1. Generate, then read every scenario and delete or fix the ones that do not fit this client.
2. Add scenarios for each behaviour in {{behaviours}}.
3. Add a test test/{{slug}}_evals.test.mjs that parses the suite with parseEvalSuite and asserts no problems
   and the ids you expect (see docs/extending/evals.md).
4. If a provider key and a running server are available, run the suite and report the result honestly,
   failures included. If not, say that it was not run.

Do not say it is done until the acceptance commands pass.
~~~

## Acceptance

```bash
node -e "import('./packages/core/src/evals.js').then(({parseEvalSuite})=>{const r=parseEvalSuite(require('node:fs').readFileSync(process.argv[1],'utf8'));console.log(r.problems.length?r.problems.join('\n'):'valid: '+r.suite.scenarios.length+' scenarios');process.exit(r.problems.length?1:0)})" evals/{{slug}}.evals.yaml
node --test test/{{slug}}_evals.test.mjs
pnpm check && pnpm test
```

The first prints `valid: N scenarios`. A live run, which only you can start with a key and a server:

```bash
pnpm dev                                          # in another terminal
pnpm eval evals/{{slug}}.evals.yaml --site {{slug}}
```

It exits `1` if a gate fails and writes `evals/results/<timestamp>.md`.
