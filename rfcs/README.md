# RFCs

An RFC (request for comments) is a written proposal for a change that is large enough to need
discussion before code. Most changes do not need one: a pull request is enough.

## When you need an RFC

[GOVERNANCE.md](../GOVERNANCE.md) says a change to the stable contract needs a decision record. An
RFC is how you propose that change before it is built. Write one for:

- a change to the stable surface in [docs/stability.md](../docs/stability.md): an SDK export, the
  plugin definition, the blueprint format, `/press/v1`, a documented command or environment variable
- a breaking change, or a deprecation
- a new boundary rule, or an exception to one in `test/architecture.test.mjs`
- a change to isolation, auth, policy or egress that alters what the platform guarantees
- a new runtime dependency that is large or hard to remove
- a change to the licence, the editions or the governance

You do not need one for a bug fix, a new plugin, a new blueprint example, a docs change, or an
internal refactor. If you are not sure, open an issue and ask. A maintainer may ask for an RFC on
any pull request.

## Lifecycle

| Status | Meaning |
|---|---|
| Draft | open as a pull request, under discussion |
| Accepted | a maintainer approved it and merged it. The work may start |
| Rejected | merged with this status and the reason, so the question is not asked again |
| Withdrawn | the author closed it |
| Implemented | the change shipped. The RFC links the release |
| Superseded by NNNN | replaced by a later RFC |

1. Open an issue if you want an early opinion. This is optional.
2. Copy [0000-template.md](0000-template.md) to `rfcs/NNNN-short-title.md`. `NNNN` is the pull
   request number, so two RFCs never collide. Fill every section.
3. Open a pull request with the label `rfc`. Discussion happens in the pull request.
4. A maintainer decides, as [GOVERNANCE.md](../GOVERNANCE.md) says. The reason is written in the
   pull request. A maintainer asks for changes, merges it as Accepted or Rejected, or you withdraw it.
5. When an RFC is accepted and the work is done, record the decision in
   [docs/decisions/](../docs/decisions/README.md) if it is an architecture decision, update the page
   that owns the rule, and add a line to [CHANGELOG.md](../CHANGELOG.md).

The RFC stays in the repository as the record of why. Commits for an RFC follow
[CONTRIBUTING.md](../CONTRIBUTING.md#commits), including sign-off.

## Index

| RFC | Title | Status |
|---|---|---|
| none yet | | |
