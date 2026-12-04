# Security policy

## Reporting a vulnerability

Do not open a public issue, pull request or discussion for a vulnerability.

Use GitHub's **private vulnerability reporting**: open the repository's **Security** tab, choose
**Report a vulnerability**, and fill in the form. Only the maintainers can read it.

Include the steps to reproduce, the version (`1.0.0` or a commit), what an attacker gains, and, if
you have one, a proposed fix. Please do not include real customer data or live credentials.

This is a volunteer project. We read every report and will answer as soon as we can, but we do not
promise a time. We will tell you whether we consider it a vulnerability, work on a fix, and credit
you in the advisory if you want it. Please give us time to release a fix before you disclose.

## Supported versions

| Version | Supported |
|---|---|
| 1.0.x | yes |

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
