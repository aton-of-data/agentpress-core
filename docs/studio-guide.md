# Studio, screen by screen

A visual guide to Studio, the admin screen of AgentPress, for the people who run clients every day.
Each section shows one screen, what it is for and what you do there. The rules behind versions,
roles and delivery are in [studio.md](studio.md).

Other languages: [Português](pt-BR/studio-guide.md) · [Español](es/studio-guide.md)

The pictures show the example client *Northwind Cloud* (`blueprints/examples/northwind-saas.yaml`) on
a local installation, answered by a real model (DeepSeek) from the client's knowledge base. The
names, e-mails and phone numbers are made up. They are regenerated for each release with
`scripts/docs-screenshots.mjs`, so a screen can differ a little from your version.

The screens added in 1.2.0 (roles, audit export, the Enterprise tag, the client's audit tab) were
taken on an installation with **no Enterprise key**, in offline mode. They show the Community state as
it is: custom roles are read-only with a notice, and an export answers that the feature needs the
Enterprise edition. The pictures under *With an Enterprise key* were taken on another installation
started with a demo key for a made-up licensee. [Tutorial 5](tutorials/05-enterprise.md) shows what
changes with a key.

Studio is at `http://127.0.0.1:8787/press/studio/` on your computer, or `https://<your-domain>/press/studio/`
when deployed. The language selector on the sign-in screen and in the sidebar switches between
Português, English and Español.

## Contents

- [Sign in](#sign-in) · [Clients](#clients)
- A client: [Summary](#summary) · [Test](#test)
- Build (versioned): [Agents](#agents) · [Rules](#rules) · [Appearance and channels](#appearance-and-channels)
- Data (applies at once): [Knowledge](#knowledge) · [Plugins](#plugins)
- Operate: [Conversations](#conversations) · [Leads](#leads) · [Board](#board)
- Measure: [Runs](#runs) · [Observability](#observability)
- Configure: [People](#people) · [Limits](#limits) · [Versions](#versions) · [Client audit](#client-audit)
- The network: [Global plugins](#global-plugins) · [Models and providers](#models-and-providers) · [Licence and edition](#licence-and-edition) · [Users](#users) · [Roles](#roles) · [Audit](#audit) · [Usage and cost](#usage-and-cost)
- [The public chat](#the-public-chat)

## Sign in

![Studio sign-in screen](images/studio/en/login.webp)

With an Enterprise key:

![Sign-in screen with the SSO button (Enterprise key)](images/studio/en/login-ee.webp)

Sign in with your e-mail and password. The first administrator comes from `PRESS_ADMIN_EMAIL` and
`PRESS_ADMIN_PASSWORD` in `.env`. An administrator creates the other people in **Users**. Everyone
changes their own password in **My password**. A session lasts 14 days.

With the Enterprise feature `sso` and the `sso_oidc` plugin set up, a second button appears under
**Sign in** with the text you chose (default *SSO da empresa*). The picture has no such button because
the installation has no key. Password sign-in stays available either way
([Tutorial 5](tutorials/05-enterprise.md#4-set-up-single-sign-on)).

## Clients

![The list of clients](images/studio/en/clients.webp)

**Overview** lists every client you can see, with this month's messages and cost against its budget.
**New client** creates one; **Import blueprint** creates one from a YAML file. A notice appears when
the edition's project cap is reached (3 projects in Community; the picture shows that notice). A
paused client shows a *paused* tag: its channels do not answer.

![The Import blueprint window](images/studio/en/import-blueprint.webp)

**Import blueprint** opens a box for the YAML. The file must start with `format: 1`. Unknown keys are
refused with their path. If the slug already exists, the client is updated and a new version is
published ([Tutorial 3](tutorials/03-first-blueprint.md)).

## Summary

![A client's summary](images/studio/en/summary.webp)

The first tab of a client: whether each part (agents, rules, appearance, channels) is published,
who gets which version now, this month's messages, cost against the budget, response time, the agent
team and the latest replies. The header has **Open chat**, **Export YAML** (the client as a blueprint)
and **Pause**.

![The exported blueprint of a client](images/studio/en/export-yaml.webp)

**Export YAML** shows the client as a blueprint, to copy. Plugin secrets are not in it.

## Test

![Testing the agents](images/studio/en/try.webp)

Talk to the client as a customer would. Pick the draft or any version, the channel (*as website*)
and the routing, or click a suggestion. Each answer shows the agent that answered, the tools it
called, the model calls, tokens and cost. Messages sent to the draft count as test evidence when
you send the version. **Compare versions** asks two versions the same question.

## Agents

![Agents of a client](images/studio/en/agents.webp)

The client's persona (who the assistant is, its tone and fixed rules) and its agents. Each agent has
a description, which the router reads to choose it, instructions, a model tier and the tools it may
use.

To change it: **Edit** opens a draft of this tab only. Change the text, then **Publish**. With review
turned on, the change waits in **Versions** for an approver.

## Rules

![Rules of a client](images/studio/en/rules.webp)

Short rules every agent of this client must follow, one per line (up to 40), such as "Never quote a
price that is not in the knowledge base". They go into the agents' instructions after the network's
rules, which are shown below them and apply to every client. Edited and published like **Agents**.

## Appearance and channels

![Appearance and channels](images/studio/en/theme.webp)

Two parts, each with its own **Edit** and version. *Appearance*: the chat's title, subtitle, colours,
light or dark mode and welcome text, and **Edit emails** for the look of the e-mails. *Channels*:
which are on (website, WhatsApp) and the code to put the chat on a website, an `<iframe>` you copy
from here.

## Knowledge

![The knowledge base](images/studio/en/knowledge.webp)

The documents the agents answer from, grouped in collections. Add them three ways: **+ Text**, drag
files onto the page or **Upload file** (`.pdf .docx .txt .md .csv .json .html`, 10 MB each; a scanned
PDF needs OCR first), or **Import URL** (one page, or up to 25 pages of one site section).

*External sources* connect an index you already have (Azure AI Search, Bedrock, Elasticsearch,
Pinecone, Vertex AI Search and others), through their plugins. The *Knowledge assistant* on the
right organises collections, imports pages and tests real questions with you. Saving applies at
once: knowledge is not versioned. The top line says whether search is semantic or by keywords only.

## Plugins

![Plugins of a client](images/studio/en/plugins.webp)

The capabilities this client uses: calculator, WhatsApp, content filter, lead capture, human handoff,
meetings, calendars and others. Each card says what the plugin does and what it may reach. Turn it on
or off, choose which agents may use its tools (*Used by*), and open *Settings*. Fields marked secret
(API keys of other services) are never shown again. **Connect** links an account, such as Google
Calendar. Saving applies at once, for this client only.

## Conversations

![The conversations inbox](images/studio/en/conversations.webp)

Every conversation from every channel, newest first. Open one to read it, with the agent that wrote
each answer. **Take over conversation** stops the bot; type in *Reply as attendant* and **Send**: the
reply reaches the customer on the same channel. **Hand back to the bot** returns it. The tag next
to the name says who is answering now (*bot* or a person).

## Leads

![Leads of a client](images/studio/en/leads.webp)

The contacts the agents collected, with what they were interested in and where they came from. **Add
contact** and **Import CSV** add your own. **remove** takes a person off every list: no agent writes to
them again until someone restores them. A person who asks not to be contacted is removed the same way.

## Board

![The board](images/studio/en/board.webp)

Work for agents, as cards: **To do**, **In progress**, **Waiting**, **Done** and **Failed**. **New card**
names an agent and a brief. A card in **To do** is picked up on its own; the agent reports on the card
and moves it. The board needs the kanban plugin on for this client. With the meetings plugin, each lead becomes a card the agent works by e-mail
([studio.md](studio.md#the-sdr-agent)).

## Runs

![The list of runs](images/studio/en/runs.webp)

One line per answer: when, channel, version (*rascunho* is the draft, from **Test**), agent, how it was
routed, tools called, model calls, tokens (and how many came from cache), cost, time to the first
token and in total, and status. **trace** opens the full trace of that answer.

## Observability

![Observability of a client](images/studio/en/observability.webp)

A dashboard for a period (24 hours by default): messages, errors, response time (p50 and p95), model
calls, tools and cost, with charts. *Events and logs* has the trace of each answer: how the message was
routed, every model call and tool call, with timings. Open it when an answer is wrong and you need to
know why.
What is recorded, and for how long: [observability.md](observability.md).

## People

![People of a client](images/studio/en/people.webp)

Who works on this client, and their role: *Owner*, *Editor*, *Attendant* or *Reader*. **Invite and
generate link** creates the person and a link to send them; they set their password from it. *What
each role can do* is listed on the right, and in [studio.md](studio.md#roles).

## Limits

![Limits of a client](images/studio/en/limits.webp)

The client's limits, which can only be stricter than the network's: monthly budget (past it, the bot
answers a fixed message without calling the model), model calls per reply (*Steps per message*),
allowed models, reasoning effort, and blocked tools and plugins. *What applies now* on the right shows
the result of the network's and the client's limits together, including how versions are published.

## Versions

![Versions of a client](images/studio/en/versions.webp)

Three counters on top: changes not published, versions waiting for approval, and what is live. *How
this client publishes* says whether a version needs approval and who gets it (**Change** sets review
and **Automatic delivery**: alpha, beta or stable). *Who gets what now* shows each version's share of
customers with its messages, error rate, response time and cost. *History* lists every version: an
approver opens one with **Details**, tries it with **Test**, then approves or rejects it. Returning to
an earlier stable version is one click.

## Client audit

![The audit tab of a client](images/studio/en/tenant-audit.webp)

The same hash-chained record as [Audit](#audit), only for this client: publishes, approvals, knowledge
and plugin changes, leads and cards. The tab needs the `audit.read` permission. **Export CSV** and
**Export JSONL** download these rows and need the Enterprise feature `audit_export` (see
[Audit](#audit)).

## Global plugins

![Plugins for the whole network](images/studio/en/global-plugins.webp)

**Network configuration**, at the bottom of the sidebar, holds what applies to every client. Here,
each plugin has one state for the whole network (available, on by default, required or blocked),
shows how many clients use it, and has its network-wide settings, such as an OAuth app. Changing the
default does not change clients that already decided.

![The SSO plugin card with the Enterprise tag](images/studio/en/global-plugins-sso.webp)

With an Enterprise key:

![The SSO plugin card with the settings saved (Enterprise key)](images/studio/en/global-plugins-sso-ee.webp)

A plugin that needs a paid feature carries an **Enterprise** tag. Without the feature its card says
*requires the Enterprise edition* and its state selector is disabled. In the picture that is
`sso_oidc`, because the installation has no key. The card text is in Portuguese in every language: the
plugin has no translation yet.

## Models and providers

![Models and providers](images/studio/en/global-models.webp)

Which AI providers have a key, the models each one offers and their price. A provider is turned on
by adding its key to `.env` and restarting: the screen shows the variable name. In offline mode none
has a key and the answers quote the knowledge base.

## Licence and edition

![Licence and edition](images/studio/en/global-license.webp)

With an Enterprise key:

![Licence and edition with an Enterprise key](images/studio/en/global-license-ee.webp)

The edition (Community without a key), the use of projects and agents against its caps, and the
features it unlocks (for example *Single sign-on*, *Custom roles* and *Audit export*, each
*included* or *not included*). An administrator pastes a key in the key box and clicks **Save key**. A key that
fails shows the reason: for example, while the vendor keys are not published every key is refused, and a key signed by anyone else is refused as an invalid signature. **Remove
key** returns to Community. A key set in `PRESS_LICENSE_KEY` wins over the one saved here. See
[editions.md](editions.md) and [Tutorial 5](tutorials/05-enterprise.md#2-install-the-key).

## Users

![Users of the network](images/studio/en/global-users.webp)

Everyone with access, and their network role (platform administrator, agency manager, auditor).
Create a user, send an invitation link, or set a password.

## Roles

![The Roles screen](images/studio/en/global-roles.webp)

With an Enterprise key:

![The Roles screen with a custom role being edited (Enterprise key)](images/studio/en/global-roles-ee.webp)

What each person can do: the built-in network roles and client roles with their permissions, and below
them the *Custom roles*. Custom roles are an Enterprise feature. Without the key the screen shows the
notice *Custom roles are part of the Enterprise edition* and the list is read-only, as in the picture.
With the feature, **Add role** and **Save roles** appear: you give each role an identifier, a name, a
scope (*Client* or *Network*) and permissions, then give it to people in **Users** or in a client's
**People** tab ([Tutorial 5](tutorials/05-enterprise.md#5-create-a-custom-role)).

## Audit

![The audit log](images/studio/en/global-audit.webp)

With an Enterprise key:

![The audit log after a CSV export, with the audit.export entry (Enterprise key)](images/studio/en/global-audit-ee.webp)

Who did what and when: sign-ins, publishes, approvals, rollbacks, knowledge and plugin changes. The
records are chained, and Studio checks the chain (*chain intact* at the top right).

![Audit export without the Enterprise feature](images/studio/en/global-audit-export.webp)

**Export CSV** and **Export JSONL** download the log. Exporting is an Enterprise feature
(`audit_export`). In the picture the installation has no key, so clicking answers with a notice and
downloads nothing. With the feature, the browser saves `auditoria.csv` or `auditoria.jsonl`.

## Usage and cost

![Usage and cost of the network](images/studio/en/global-usage.webp)

Messages, model calls, input tokens (and from cache), output tokens, cost and average time per client
this month, with the prices used in the calculation below the table.

## The public chat

![The public chat page](images/studio/en/chat.webp)

With an Enterprise key:

![The public chat without the platform's branding, from a client with hide_branding (Enterprise key)](images/studio/en/chat-ee.webp)

What customers see at `/c/<client>`. Its look comes from **Appearance and channels**. Once the
platform is deployed, link to this page or embed it in a website with an `<iframe>`
([ai-assisted-setup.md](ai-assisted-setup.md#limits)).
