# Governance

This is a small project. Its rules are small too.

## Who decides

The maintainers decide what is merged, what is released and what the project will not do. Today the
maintainer is [@aton-of-data](https://github.com/aton-of-data), listed in
[MAINTAINERS.md](MAINTAINERS.md) and [.github/CODEOWNERS](.github/CODEOWNERS). When there is more than one, they decide together, and a
disagreement they cannot settle is decided by the person who owns the affected area in CODEOWNERS.

A maintainer is a person who has write access and has been reviewing and merging steadily.
Maintainers are added by the existing maintainers, and a maintainer who has been away for a long time
may be moved to emeritus: the history stays, the access goes.

## What anyone can do

Anyone can open an issue, comment, propose a change and review a pull request. A review from a
non-maintainer is welcome and is read.

## How a change is decided

| Kind | Needs |
|---|---|
| Typo, fix, docs, a test | one maintainer approval |
| A new plugin, a new blueprint example | one maintainer approval and the checklist in [CONTRIBUTING.md](CONTRIBUTING.md) |
| A change to `packages/core`, to isolation, auth, policy or egress | a maintainer approval and a test that fails without the change |
| A new exception in `test/architecture.test.mjs` | a maintainer approval, with the reason written in the line |
| A change to the stable contract ([docs/stability.md](docs/stability.md)) | an [RFC](rfcs/README.md), then a decision record (below) and the version rule in the stability page |
| A new runtime dependency | the reason in the pull request, and a maintainer approval |

The maintainer may say no, including to a good change that does not fit. The reason is written in
the issue or pull request.

## How decisions are recorded

- **Small decisions** live in the pull request or issue where they were made. Close it with the
  reason.
- **Decisions that change the contract, the boundaries or the roadmap** get a short note in the pull
  request description with: what was decided, what else was considered, and why. After merging, the
  change is in [CHANGELOG.md](CHANGELOG.md), and a changed rule is in the page that states it
  ([docs/stability.md](docs/stability.md), [docs/architecture.md](docs/architecture.md)).
- **An RFC** ([rfcs/](rfcs/README.md)) is the written proposal for a change to the contract, a new
  boundary rule or a deprecation. The maintainers decide in the pull request that holds it.
- **An architecture decision record** ([docs/decisions/](docs/decisions/README.md)) is the short,
  permanent note of a decision about how the project is built. Decisions made so far are listed there.
- Nothing is decided in private chat. If it was talked about elsewhere, the outcome is written down
  where the project can see it.

## Deprecation policy

The stable surface and the rule for changing it are in [docs/stability.md](docs/stability.md). The
policy for removing something stable is:

1. The deprecation is proposed in an [RFC](rfcs/README.md) unless it is trivial.
2. It is marked in [CHANGELOG.md](CHANGELOG.md) and in the page that documents the item. Where a
   replacement exists, the old name keeps working (for a tool, `formerly`).
3. It is removed only in the next MAJOR version, with a **Breaking:** line and an **Upgrading**
   section in the release notes.
4. Anything that stability.md lists as internal can change in any release without this process.

Security fixes are made for the latest minor of the current major ([SECURITY.md](SECURITY.md)).

## Releases

A maintainer cuts a release by the steps in [RELEASING.md](RELEASING.md): updates
[CHANGELOG.md](CHANGELOG.md), tags `vX.Y.Z`, and the release workflow tests, publishes to npm with
provenance, pushes the image and creates the GitHub release. Versions follow
[Semantic Versioning](https://semver.org/) as [docs/stability.md](docs/stability.md) defines it.

## Changing this document

By pull request, like any other change, approved by a maintainer.
