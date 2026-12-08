# Security policy

## Reporting a vulnerability

Do not open a public issue, pull request or discussion for a vulnerability.

Use GitHub's **private vulnerability reporting**: open the repository's **Security** tab, choose
**Report a vulnerability**, and fill in the form. Only the maintainers can read it. The direct link is
<https://github.com/aton-of-data/agentpress-core/security/advisories/new>.

Include the steps to reproduce, the version (for example `1.1.0`, or a commit), what an attacker gains, and, if
you have one, a proposed fix. Please do not include real customer data or live credentials.

This is a volunteer project. We read every report and will answer as soon as we can, but we do not
promise a time. We will tell you whether we consider it a vulnerability, work on a fix, and credit
you in the advisory if you want it. Please give us time to release a fix before you disclose.

## Supported versions

Security fixes are made for the latest minor version of the current major version. To get a fix,
upgrade to that version. There is no promise to backport to older minors or to a previous major.
What counts as a PATCH, MINOR or MAJOR change is in [docs/stability.md](docs/stability.md#versions),
and how a release is made is in [RELEASING.md](RELEASING.md).

| Version | Supported |
|---|---|
| Latest 1.x minor | yes |
| Older 1.x minors | no, upgrade |
| Before 1.0 | no |

## In scope

Anything that lets one client read or affect another client's data, escalate a Studio role, bypass a
policy, reach private network addresses through a plugin, or spend a client's model budget without
going through the rate limits.

## Out of scope

- A malicious plugin that does what the plugin contract allows. Plugin code is trusted code in the
  same process, by design. It is in scope when a plugin escapes a guarantee that
  [docs/security.md](docs/security.md) claims.
- Weaknesses of a deployment the operator configured against the checklist in
  [docs/deployment.md](docs/deployment.md) (no TLS, `PRESS_DEMO=1` in production, an exposed database).
- Issues in third-party packages with no way to reach them through this code. Report them to the
  package. A vulnerable dependency we ship is in scope: say which one.
- Reports that need physical access, or that depend on a stolen administrator token.

The security model and its known gaps are in [docs/security.md](docs/security.md).
