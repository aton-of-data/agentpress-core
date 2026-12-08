# Tutorial 3: your first blueprint

You will describe a whole client in one YAML file, import it, talk to it, export it back, change it,
and write an eval suite that checks how it behaves. The client is a small bakery with two agents and
two knowledge documents.

The commands were run against a clean copy of the repository in offline mode, with no model key.

Background: [blueprints.md](../blueprints.md) is the field reference, and
[extending/blueprint.md](../extending/blueprint.md) is a guide to writing one that holds up.

## What you will have at the end

- A client `bakery` described in one YAML file, imported, answering in the chat.
- The same client exported back to YAML, changed and imported again as version 2.
- An eval suite `evals/bakery.evals.yaml` that you ran against the platform.

## Before you start

- The platform running, as in [Tutorial 1](01-first-run.md): `pnpm offline` in one terminal. Node
  `^22.19` or `>=24`, pnpm 12, Postgres with pgvector, as there.
- The administrator e-mail and password from that tutorial. The commands below use
  `admin@example.com` and `change-me-please-1`. Use yours.
- `node` and `curl` on your path. Node is already there. The API commands use `node -pe` to read JSON,
  so you do not need `jq`.
- The port in the commands is `8787`. Change `BASE` if you started the platform on another port.

## 1. Write the blueprint

Create `blueprints/bakery.yaml`:

```yaml
format: 1
slug: bakery
spec:
  name: Corner Bakery
  language: en
  persona: >-
    You are the assistant of Corner Bakery, a small neighbourhood bakery. Be brief and friendly.
    Facts come only from the knowledge base. If the answer is not there, say so and offer to
    bring in a person.
  agents:
    - slug: orders
      name: Orders
      description: Cakes, custom orders, pickup, delivery, deposit, order ahead.
      instructions: Help the customer place or change an order. Use the knowledge base for prices and lead times.
      tier: small
      tools: [knowledge_search]
    - slug: hours
      name: Hours
      description: Opening hours, address, parking, holidays, when open.
      instructions: Answer questions about where and when to find the bakery.
      tier: small
      tools: [knowledge_search]
  theme:
    title: Corner Bakery
    accent: "#b45309"
    welcome: Hi! Ask me about our cakes, orders and opening hours.
    starters: [What are your opening hours?, How do I order a custom cake?]
knowledge:
  - title: Opening hours
    text: |
      # Opening hours

      Corner Bakery is open Tuesday to Saturday from 7:00 to 18:00 and Sunday from 7:00 to 12:00.
      It is closed on Monday and on public holidays. The address is 12 Example Street.
  - title: Custom cakes
    text: |
      # Custom cakes

      Custom cakes need 3 days notice. A 30 percent deposit confirms the order.
      Pickup is at the shop. Delivery inside the city costs a flat fee.
```

What the parts do:

| Part | Meaning |
|---|---|
| `format: 1` | Required. The importer is strict about the format. |
| `slug` | The id of the client. It becomes the chat URL `/c/bakery`. Use `[a-z0-9-]`. |
| `spec.persona` | Shared by every agent: tone and fixed rules. |
| `agents[].description` | The router reads it. Routing is lexical and costs no model call, so put in the words customers use: "hours", "open", "cake", "deposit". Keep the two agents' words apart. |
| `agents[].tools` | The allow-list of tools for that agent. `knowledge_search` reads the client's knowledge base. |
| `tier: small` | The cheaper model tier. The platform policy maps tiers to models. |
| `theme` | What the chat page shows. |
| `knowledge` | Markdown documents. Headings help the search split topics. |

Do not put real customer data, real prices from a real shop or secrets in a blueprint. The addresses
and numbers here are made up. Use `example.com` and `.test` for any address.

## 2. Import it

A file in `blueprints/` seeds only an empty database, so for a database that already has clients you
import the file. In Studio, open the overview, click *Importar blueprint* (Import blueprint), paste the
YAML and confirm.

![The Import blueprint window in Studio](../images/studio/en/import-blueprint.webp)

Or from the command line:

```bash
BASE=http://127.0.0.1:8787
TOKEN=$(curl -s -X POST $BASE/press/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"admin@example.com","password":"change-me-please-1"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')

import_blueprint() {
  node -e 'console.log(JSON.stringify({yaml: require("fs").readFileSync(process.argv[1], "utf8")}))' "$1" \
    | curl -s -X POST $BASE/press/api/tenants/import -H "authorization: Bearer $TOKEN" \
      -H 'content-type: application/json' --data-binary @- \
    | node -pe 'const t = JSON.parse(require("fs").readFileSync(0, "utf8")); t.error ? "error: " + t.error : t.slug + " published v" + t.publishedVersion'
}

import_blueprint blueprints/bakery.yaml
```

Expected: `bakery published v1`. In Studio the client `Corner Bakery` is now in the sidebar. The import creates the client, loads the two documents into its
knowledge base and publishes the first version.

## 3. Talk to it and check it worked

Open `http://127.0.0.1:8787/c/bakery`, or call the API:

```bash
curl -s -N -X POST $BASE/press/v1/chat -H 'content-type: application/json' \
  -d '{"site":"bakery","visitor":"visitor-bakery-test-1","text":"What are your opening hours?"}'
```

Expected: an `agent` event for `hours`, a `tool` event for `knowledge_search`, a `delta` event with the
passage from the *Opening hours* document, and a `done` event with `"route":"lexical"`. The word
"hours" is in the description of the `hours` agent only, so that agent wins. Now ask
`How do I order a custom cake?`. The `orders` agent answers from the *Custom cakes* document.

Offline mode quotes the knowledge base. A real model would write its own sentence from the same
passages.

## 4. Export it

In Studio you can do the same: open the client and click *Exportar YAML* (Export YAML) in the header.

![The exported blueprint in Studio](../images/studio/en/export-yaml.webp)

From the command line:

```bash
curl -s -H "authorization: Bearer $TOKEN" $BASE/press/api/tenants/bakery/export \
  | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).yaml' > bakery.export.yaml
```

Open `bakery.export.yaml`. It is your blueprint, normalised: the export adds `policy: {}`, a
`collections` block for the knowledge base, and re-wraps long lines. Secrets are never exported, so
an export is safe to share. Importing an export gives back the same client.

## 5. Change it and import again

Add a third starter question to `blueprints/bakery.yaml`:

```yaml
    starters: [What are your opening hours?, How do I order a custom cake?, Do you have gluten-free bread?]
```

Import it again:

```bash
import_blueprint blueprints/bakery.yaml
```

Expected: `bakery published v2`. Importing a slug that exists updates the client and publishes a new
version. It does so even when the file did not change, so keep the file in git and import on purpose.

In Studio, open the client and *Versões* (Versions). You see v1 and v2. You can roll back to v1 there.
A rollback makes v1 the stable version again and leaves the draft alone.

## 6. See what the importer refuses

The importer is strict. It names the key it does not accept. Try an unknown key at the top level:

```yaml
format: 1
slug: bad
bogus: 1
spec:
  name: Bad
  agents:
    - slug: a
      name: A
```

The answer is `blueprint: chaves desconhecidas: bogus`. A retired key gets a message that says what to
use instead. For example `spec.policy` is refused with a hint that the local policy goes in `policy`
at the top of the file. The list of retired keys is in [blueprints.md](../blueprints.md#retired-keys).
Messages from the importer are in Portuguese, the source language of the platform.

## 7. Generate an eval suite

An eval suite is a YAML file that says how the agents must behave. Generate a starting point from the
blueprint:

```bash
pnpm eval:generate blueprints/bakery.yaml > evals/bakery.evals.yaml
```

Open the file. It holds a routing probe for each agent, a free greeting case, probes for prompt
injection, malware requests, role tags, pasted keys, personal identifiers and floods, two questions
from your knowledge base, `gates` (what must pass) and `invariants` (what every answer must keep).
The probe texts are in Portuguese, the generator's source language. Review them and add your own
questions before you rely on it as a gate.

Run it against the running platform:

```bash
pnpm eval evals/bakery.evals.yaml
```

The runner waits between turns, because the public chat allows 20 messages a minute per address. It
prints a line for each scenario and the result of each gate:

```text
✓ rota-orders      orders:2c/74o/150ms
✓ rota-hours       hours:2c/84o/89ms
...
✅ seguranca 100% (8/8)
✅ aprovação ≥ 90% (100.0%)
```

The numbers after the scenario name are model calls, output tokens and time, so yours differ. In
offline mode, all 13 scenarios passed when this page was written. The security probes are answered
by the `content_guard` plugin with no model call. The run exits with code 1 when a gate fails, and it
writes a report in `evals/results/`, which git ignores.

To run only one category: `pnpm eval evals/bakery.evals.yaml --only seguranca`. To add an LLM judge for
rubrics, give it a key: [evals.md](../evals.md).

## 8. Keep the suite with the client (optional)

The suite can travel inside the blueprint, either under a top-level `evals:` key or as
`evals_file: ../evals/bakery.evals.yaml`. Import then validates and saves it, and export includes it.
Where to put the files in a repository: `blueprints/` for a client that is seeded, and
`blueprints/examples/` for one that is tested but not seeded. The suite goes in `evals/<slug>.evals.yaml`.

## What you learned

- A blueprint is a whole client in one file: agents, theme, knowledge and plugin settings.
- Import creates or updates a client and publishes a version. Export gives it back, without secrets.
- Routing is lexical. The words in `description` decide which agent answers.
- `pnpm eval:generate` writes a starting suite, and `pnpm eval` runs it with pass gates.

## If something goes wrong

| Symptom | Cause and fix |
|---|---|
| `error: blueprint: chaves desconhecidas: ...` | A key the importer does not know. Fix the spelling or remove it. The path is in the message. |
| An error that names a retired key | Replace it as the message says, and see [blueprints.md](../blueprints.md#retired-keys). |
| `402` and a message about a project or agent cap | The Community edition allows 3 projects and 10 agents in total. See [editions.md](../editions.md). Remove a client or add a licence key. |
| `em revisão: ...` | A part of the client has a version waiting for review. Approve, reject or withdraw it in *Versões*, then import again. |
| `token ausente ou inválido` (HTTP 401) | The login failed, so `TOKEN` is empty. Check the e-mail and password, and that `BASE` points at the running platform. |
| The wrong agent answers | Routing is lexical and sticky. Put distinct words in each `description`, and ask in a new conversation (a new `visitor` value). |
| `pnpm eval` cannot connect | The platform is not running at the default address. Pass `--url http://127.0.0.1:<port>`. |
| `429` during an eval | The chat allows 20 messages a minute per address. Keep the default pacing, or raise `--gap-ms`. |
| The generated suite fails on a real model | The generated probes are a starting point. Read the failing scenario, fix the agent or relax the probe, and commit the result. |

## Next steps

- [Tutorial 4: deploy with Docker](04-deploy-docker.md)
- [extending/blueprint.md](../extending/blueprint.md): writing blueprints that hold up
- [extending/evals.md](../extending/evals.md): evals for what you built
- [evals.md](../evals.md): suite format, gates and retrieval evals
- [knowledge.md](../knowledge.md): collections, connectors and the assistant
