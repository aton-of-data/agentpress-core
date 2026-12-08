# 0010. Opt-out check-in and an Enterprise usage report

- Status: Accepted
- Date: 2026-12-08

## Context

The maintainers cannot see how many installations exist, which versions run, or which sit at the
Community caps (3 projects, 10 agents). Installations cannot learn that a new version or a security
fix exists. Enterprise agreements need a way to count use, also on air-gapped installations.
What is sent is described in [telemetry.md](../telemetry.md).

## Decision

- Once a day each installation sends a small JSON: version, edition, counts of projects and agents,
  the caps, a random instance id, the runtime and the Node and OS names. It is **on by default** and
  turned off with `PRESS_TELEMETRY=off` or `DO_NOT_TRACK=1`. `PRESS_TELEMETRY=print` shows it without
  sending. The first start logs one line that says so.
- It never sends chat content, names, e-mails, hosts, URLs, IPs, models or keys. For Enterprise it
  sends a short key id and the licensee's name, which the agreement covers.
- Failure never blocks: 5 second timeout, errors ignored, no retry before the next day.
- The licence check stays offline ([0002](0002-open-core-editions-with-offline-keys.md) is
  unchanged). The check-in grants and removes nothing.
- Enterprise installations that cannot reach the server produce the same data with
  `agentpress license report` or Studio and send it by e-mail.
- `white_label` is an Enterprise feature: the chat shows "Feito com AgentPress", and only a key with
  `white_label` can hide it with `theme.hide_branding`.

## Consequences

- The maintainers see installations at the caps, which informs the Community limits and Enterprise
  conversations.
- Operators who care can turn it off with no loss of function (they miss the update notice).
- The page must be reviewed by a lawyer before launch; the receiver keeps raw data 90 days.
- The `keyId` is a claim, since check-ins are not signed.

## Alternatives

- **Opt-in only.** Rejected: almost nobody opts in, so the numbers would say nothing. Tools such as
  n8n, Grafana, Mattermost and HashiCorp products also report version data by default with an
  opt-out.
- **An online licence check.** Rejected: it adds an outage path to production and fails on
  air-gapped installations.
- **Nothing.** Rejected: the project would stay blind to its use and could not warn about updates.
