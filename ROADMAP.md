# Roadmap

The themes the project intends to work on. It is a direction, not a promise: there are no dates, and
an item can change or drop. The reasoning and the full list are in
[docs/open-source.md](docs/open-source.md#5-is-the-core-complete-and-reproducible). What is stable
today is in [docs/stability.md](docs/stability.md). A proposal that changes the contract goes
through an [RFC](rfcs/README.md).

## Now: launch readiness

Steps only a maintainer can do, listed in [docs/open-source.md](docs/open-source.md): choose the
name and check trademarks, create the organisation, turn on branch protection and private
vulnerability reporting, run a secret scan over the history, set up npm publishing, generate the
vendor key pair for [editions](docs/editions.md), have a lawyer read `ee/LICENSE`, `TRADEMARK.md` and the
support agreement template. Prices are negotiated with each customer, so there is no price list to
publish.

## Next: a complete self-hosted product

- **First run in the browser.** Create the admin, pick a provider and create the first project
  without editing environment variables.
- **Plugin installation from npm or a URL.** Install from a folder or a `.tgz` already works
  ([docs/cli.md](docs/cli.md)). An npm package name or a URL, with a checksum, is not built.
- **Plugin directory.** A listing of reviewed plugins. It needs a review of every version, or
  process isolation, first ([ADR 0006](docs/decisions/0006-plugins-are-trusted-in-process-code.md)).
- **Update awareness.** An opt-in notice in Studio when a newer version exists. No automatic code updates.
- **Outbound webhooks** for events such as a new lead or a handoff. The OpenAPI description of the
  admin API exists ([docs/reference/openapi.yaml](docs/reference/openapi.yaml)).
- **Safer tokens.** API tokens that expire and can be limited to one project.
- **Documentation site** generated from `docs/`.

## Next: Enterprise

Built in 1.2.0, see [docs/enterprise.md](docs/enterprise.md): the `ee/` folder, SSO with OpenID
Connect, custom roles and audit export
([ADR 0001](docs/decisions/0001-apache-core-and-future-ee.md),
[ADR 0009](docs/decisions/0009-enterprise-features-in-ee-and-core.md)).

- **SAML** for SSO.
- **SCIM provisioning** of users, so an administrator does not add each person by hand.
- **Enforced SSO**: an option to turn off password sign-in once SSO works.

## Later: reach

- **Themes as packages.** Today a theme is data in the blueprint.
- **A custom domain per project.**
- **Anonymous usage counts**, opt-in, to know how many installations exist.
- **Server on Bun**, once the harness runs on it ([docs/bun.md](docs/bun.md)).
- **A hosted service.** Not built.

## How to influence it

Open an issue with the feature form, or an RFC for a contract change. Maintainers decide
([GOVERNANCE.md](GOVERNANCE.md)).
