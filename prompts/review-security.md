# Prompt: review for security

Use it to review a pull request, a plugin or a deployment. The agent reads and reports. It does not
change code unless you ask in a second step.

## Fill in

| Placeholder | Example |
|---|---|
| `{{target}}` | "the diff of this branch against main", "plugins/order_status", "our deployment on Vercel and Neon" |
| `{{threat_model}}` | "a malicious customer in the public chat; a compromised third-party API" |
| `{{asset}}` | "other clients' data, the model budget, our Resend account" |

## Prompt

~~~text
Review {{target}} for security problems. Threat model: {{threat_model}}. What must not be lost: {{asset}}.
Do not modify any file. Report only.

Read first:
1. AGENTS.md
2. docs/security.md (trust boundaries, enforced guarantees, known gaps) and docs/architecture.md#boundaries
3. docs/stability.md (the stable surface) and, for a deployment, docs/deployment.md
4. test/architecture.test.mjs, test/security.test.mjs, test/http.test.mjs (what is already proved)

Check, for a plugin or a diff:
- Isolation: is the client always taken from the roster, URL or session, never from a tool argument? Can one
  client's data reach another's? Is every store call given the tenant id?
- Egress: only ctx.fetch or pluginFetch. Are declared hosts the least needed? Is `network:*` justified? Are
  redirects and private addresses still refused? Does anything build a URL from model input beyond path and query?
- Secrets: typed `secret`; never logged, returned to the model, exported in a blueprint or put in a prompt.
- Untrusted input: arguments checked, numbers clamped, strings capped. Outside text (API answers, pages, e-mail)
  is returned as data and never reaches a prompt as an instruction. Is there a prompt-injection scenario in the evals?
- Public routes (channels, webhooks): authentication over the raw body with a constant-time compare,
  body size bound, rate limits per client and per sender, a turn slot, 404 for unknown clients.
- Permissions: declared and used; a hook that rewrites text declares prompt:modify or answer:modify.
- Auth and roles in Studio routes: the permission is checked on the server, audited, and cannot be self-granted.
- SQL: parameterised, none in plugins. Dependencies: nothing new without a reason; run the audit.
- Boundaries: no new exception in test/architecture.test.mjs; `git diff` for weakened tests or gates.

Check, for a deployment: the checklist of docs/deployment.md and docs/product.md#checklist-before-real-clients,
PRESS_DEMO and PRESS_AUTH_DISABLED unset, TLS, PRESS_TRUST_PROXY only behind your own proxy, PRESS_SECRET set,
admin token handling, backups, and what the egress proxy does about DNS rebinding.

Method: read the code, then try to break each claim with a test you write in a temp folder or in your head.
Do not run anything against a production system. Do not paste secrets you find; say where they are.

Report, most serious first. For each finding: severity (high, medium, low), where (file and line), what an attacker does,
the evidence (the lines, or a failing test), and the smallest fix. Then list what you checked and found fine, and what you could not check.
If you find nothing, say so and say how you looked. A vulnerability in this repository goes to SECURITY.md's private channel, not to a public issue.
~~~

## Acceptance

The review is the output, so check the output:

- [ ] Every finding has a file and line, evidence and a fix. None is a guess presented as a fact.
- [ ] The report lists what was checked and what was not.
- [ ] No file was changed: `git status --short` is empty.
- [ ] You can reproduce each high finding yourself before you act on it.

```bash
git status --short
pnpm test
pnpm audit --prod
```

Fix findings in a separate change with a test that fails without the fix (`test/security.test.mjs` or
`test/http.test.mjs` for core changes).
