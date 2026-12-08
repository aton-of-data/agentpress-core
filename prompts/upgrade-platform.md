# Prompt: upgrade the platform in a product

Use it to take a new release of AgentPress Core into a product that was generated from it.

## Fill in

| Placeholder | Example |
|---|---|
| `{{from_version}}` | `1.0.0` |
| `{{to_version}}` | `1.1.0` |
| `{{release_source}}` | path of a checkout of the new release, or "npx agentpress-core" |
| `{{own_paths}}` | "plugins/acme_*, blueprints/, evals/acme.evals.yaml, brand/" |

## Prompt

~~~text
Upgrade this product from AgentPress Core {{from_version}} to {{to_version}}. The new release is in
{{release_source}}. These paths are ours and must not be overwritten: {{own_paths}}.

Read first:
1. AGENTS.md
2. docs/product.md, section "Taking platform updates", and "What you may change and what you must not"
3. CHANGELOG.md of the new release: every entry from {{from_version}} to {{to_version}}, and its "Upgrading" section
4. docs/stability.md of the new release: what changed in the stable surface

Constraints:
- Work on a branch of the product repository, never on main. Do not push.
- Replace only platform paths from the new release: packages/core, apps/studio, apps/web, profiles/press,
  scripts, test, docs, config/providers.yaml, evals/run.mjs, evals/retrieval.mjs, and shipped plugin folders
  that this product did not modify. If this product modified a platform file, stop and report the conflict.
- Merge package.json and pnpm-lock.yaml by hand: keep this product's scripts; take the release's dependency
  versions. Do not edit the pinned @deepseek-ai/* versions except to match the release.
- Apply every change the "Upgrading" section asks for to our blueprints and plugins (retired keys,
  renamed tools, new required fields). Show each edit.
- Do not touch secrets, .env or data/.

Steps:
1. List the changes between the versions that affect this product: breaking changes first.
2. Copy the platform paths. Show `git status` and `git diff --stat`.
3. Merge package.json and install: pnpm install --frozen-lockfile (use the lockfile of the release).
4. Edit our blueprints, plugins and evals as the notes say.
5. Run the acceptance commands. Fix what fails in our own paths; for a failure in a platform path, stop
   and report it instead of patching the platform.
6. Write a summary for the pull request: versions, breaking changes handled, commands run and results,
   anything not verified (live evals, staging).

Do not say it is done until the acceptance commands pass.
~~~

## Acceptance

```bash
pnpm install --frozen-lockfile
pnpm check && pnpm test        # needs Postgres
pnpm dump-config               # the resolved composition still builds
git diff --stat -- plugins blueprints evals   # only our own files, only the edits the notes asked for
```

If the project uses the `agentpress` command line, also run `agentpress check` and `agentpress doctor`
([docs/cli.md](../docs/cli.md)). Then, on a staging instance with a provider key, `pnpm eval <suite>` for
each client: the `seguranca` category must still pass 100%. Deploy only after that.
