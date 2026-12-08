## What and why

<!-- What changes, and why. Link the issue: "Closes #123". -->

## How it was tested

<!-- Commands you ran and what you saw. A behaviour change has a test that fails without it. -->

## Checklist

- [ ] `pnpm check && pnpm test` pass.
- [ ] I added or changed tests for what I changed.
- [ ] The architecture boundaries pass without a new exception (`test/architecture.test.mjs`), or the exception is justified above.
- [ ] A plugin: tool names start with the plugin id, permissions are the least that work, secrets are `secret` settings, arguments are checked.
- [ ] A blueprint: `format: 1`, no retired key, no secret, no real personal data.
- [ ] No new runtime dependency, or the reason is above.
- [ ] Docs updated. A user-visible change or a contract change adds a line under **Unreleased** in `CHANGELOG.md`.
- [ ] Commit titles are Conventional Commits in English, with no `Co-authored-by` trailer (`node scripts/check-commits.mjs --require-signoff origin/main HEAD`).
- [ ] Every commit has a `Signed-off-by:` line (`git commit -s`), which certifies the [DCO](https://developercertificate.org).
- [ ] This is not a security vulnerability. Those go through [SECURITY.md](../SECURITY.md), privately.
