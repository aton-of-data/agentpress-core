# Studio: running clients day to day

Studio is at `/press/studio/`. Sign in with your e-mail and password (the first administrator
comes from `PRESS_ADMIN_EMAIL` / `PRESS_ADMIN_PASSWORD`; an administrator sets other people's
passwords in *Usuários* → *definir senha*; everyone changes their own in *Minha senha*). Sessions
last 14 days (`PRESS_SESSION_DAYS`). Access tokens still work for integrations: sign in with your access token (an administrator gives it
to you; it is shown only once, so keep it in a password manager).

## Roles

| Role | Scope | Can |
|---|---|---|
| Administrador da plataforma | all clients | everything, including global policy, plugins and users |
| Gestor da agência | all clients | create, edit, publish and delete clients; approve versions; manage their people |
| Auditor | all clients | read clients, conversations, costs, leads, the board and the audit log |
| Dono | one client | everything inside that client, including people, its policy and approving versions |
| Editor | one client | agents, knowledge, theme, plugin settings, the board, sending versions (not approving them) |
| Atendente | one client | inbox: read and answer conversations, see leads, and move cards on the board |
| Leitor | one client | read only, including the board |

## Versions, review and progressive delivery

Each construct tab is read-only. **Editar** opens a branch for that part only:
Agentes (agents and shared persona), Regras, Aparência, Canais. Knowledge and
plugin settings apply immediately and do not open a branch (see below why).

**Publicar** on that tab opens a pull request for that part alone. Other tabs can
have their own open pull requests at the same time. With *Exigir revisão* on
(Limites, per client or for the whole network), the pull request waits in
**Versões** until an approver accepts or rejects it. Without review, it merges
on publish. Either way the audience comes from *Entrega automática* in Limites
(estável, or an alfa/beta slice) — the author does not pick it each time. The
first version ships the whole client to estável, because nothing is live yet.

An approver (Dono, Gestor da agência or Administrador) opens the pull request in
**Versões**, reads the diff for that part, can talk to that version in **Testar**,
then approves or rejects. By default the author cannot approve their own version;
a client can allow it only if the network does. Approving rebases the part onto
whatever is estável at that moment, so a theme pull request merged in between
is kept.

**Delivery is real, on the server.** Each customer falls in a fixed bucket (0–99)
computed from the client and the customer's channel id. Alpha takes the lowest
buckets, beta the highest, stable the rest. During a transition the server answers
different customers with different versions at the same time, a customer always gets
the same version, and raising a percentage only adds customers. Every run records the
version that answered (`spec_version`), so **Versões** shows messages, error rate,
latency and cost per version side by side.

**Who can change delivery.** Giving more customers to a version that was never stable
needs an approver when review is on. Lowering a percentage, stopping a slice
(*Parar*) and returning to a previous stable version (*Voltar para esta*) only need
publish rights, so anyone on call can back out fast. Rolling back does not touch the
draft. Every step is in the audit log (`release.submit`, `release.approve`,
`release.reject`, `release.withdraw`, `release.rollout`, `tenant.rollback`).

### Why Conhecimento and Plugins are not versioned

They sit in their own nav group, **Dados**: saving applies at once.
This is deliberate for now:

- **Knowledge is data, not behaviour.** It changes often (FAQ, prices, hours) and is
  large; versioning it would mean a snapshot of documents *and* embeddings per
  version and version-aware search. Every change is in the audit log
  (`knowledge.create|update|upload|import_url|collection.delete`), deletes ask first,
  and the knowledge page has a search tester to check answers before relying on them.
- **Plugin settings carry secrets**, which are kept out of version snapshots on
  purpose (exports strip them too).
- **The behaviour risk is covered where it is.** Which tools an agent may use is part
  of the agent (versioned). But an agent *without* an explicit tool list receives
  every tool of every enabled plugin, so turning a plugin on widens behaviour at
  once. With *Exigir revisão* on, **turning a plugin on needs `tenant.release.approve`**;
  turning one off narrows and never waits (the same rule as rollouts). Give agents an
  explicit tool list to make plugins inert until a reviewed version lists them.

Revisit when clients need to stage knowledge (for example a price table that must
go live with a campaign): the path is per-document history plus a "publish at" date,
not full knowledge versions.

## Inbox and human handoff

When an agent hands off (or an attendant clicks **Assumir conversa**), the bot stops
answering that conversation. Replies typed in **Conversas** reach the customer: on
WhatsApp directly, on the web chat within a few seconds. **Devolver ao bot** hands it
back. Task runs that the board starts stay out of **Conversas**; the report is on the card.

## Board

**Quadro** is on every client. A card names an existing agent (including one marked
*só no quadro*). Dropping it on **A fazer** schedules a run; the agent reports on the
card and can move it to **Aguardando**, **Feito** or **Falhou**. **Em andamento** is
the worker's column.

### The SDR agent

The meetings plugin turns each lead into a card, and the agent works it by e-mail: it reads
the site chat and the replies, records what the lead said, answers, sends one support
material when it helps, and asks one question at a time.

- **Score.** 0 to 100, the sum of what is known: company and problem (15 each); niche, role,
  channel, volume, timeline and CNPJ (10 each); name and systems (5 each). Cards are ordered by
  score. The code computes it, not the model.
- **Company.** A CNPJ the lead wrote is checked (digits, then BrasilAPI or Minha Receita).
  *Large* is: active, size "Demais", outside Simples, and a registered capital from
  *Capital social mínimo* (R$ 1,000,000).
- **Confidence.** 0 to 100 that the lead belongs to that company: active CNPJ 40, the domain of a
  mailbox that answered is the company's name 25 (required), the name matches 15, corporate
  mailbox 10, answered 10. A CNPJ alone proves nothing: it is public.
- **Who reaches the calendar.** Only a large company with the minimum score (75) and confidence
  (80), name, company, niche and problem known, and the lead's own sentence, in an e-mail reply,
  saying they want to implement. A brand that differs from the registered name does not pass by
  itself: **Liberar agenda para este lead** on the card is a person vouching for it.
- **Everybody else** is served by e-mail, start to end, and is never offered a call. With
  *Condições do piloto por e-mail* filled in, the agent presents them, word for word, and closes.
  Without it, it agrees the scope, never mentions a price, and the team gets a notice to answer.
- **Conversas → E-mail.** Every lead's thread is there. Sending a message takes it over: it leaves
  in the same thread, signed by the person, and the agent stops until **Devolver ao bot**.
- **Booking.** The e-mail carries a link to `/press/agendar/<client>/<card>`: a page with every
  free time of the next two weeks in the connected calendar. The lead picks one, and the event
  is created with a Google Meet. The person who takes the call gets the profile and score by
  e-mail (*Encaminhar para*).
- **Materials.** *Materiais de apoio* in **Plugins → Reuniões**: a list of `id`, `title`,
  `description`, `when` and `url`. No lead gets the same one twice.
- **Limits.** One e-mail per run, three in a row without an answer (24, 48 and 72 hours apart),
  twenty in all. A request to stop, or a
  spam complaint, moves the contact to **Leads → Removidos**: no list or chat makes the agent
  write again until a person restores it.

### Google Calendar

**Plugins → Google Agenda → Conectar** opens Google's page and comes back connected; the same
button is on the board. The booking page then shows only free times and creates the event
on that calendar, and Google sends the invitation. The platform admin registers the OAuth app once
for all clients (Google Cloud, with the Calendar API on): see
[plugins.md](plugins.md#connecting-external-tools-connection).

### E-mail through Resend

With a Resend key the board's e-mails leave through Resend; without one, connect Gmail in
**Plugins → Reuniões**. It is per client, in **Plugins → Reuniões**:

1. In Resend, verify the sending domain, and turn on **Receiving** on a dedicated subdomain
   (its MX record must be the lowest priority there), or use the `<id>.resend.app` address.
2. Create an API key with **Full access**. A *Sending access* key cannot read replies.
3. Create a webhook to `PRESS_PUBLIC_URL/press/channels/resend/<slug>` with `email.received`,
   `email.bounced`, `email.complained` and `email.suppressed`.
4. Fill in the key, the sender, the reply domain and the webhook secret (`whsec_…`), then
   connect a calendar or fill in **Encaminhar para**. Until all are set, cards wait in **A fazer**.

A reply wakes the agent on a **Aguardando** card. An automatic reply, or a reply to a closed
card, is shown on the card and wakes nobody. A permanent bounce, a spam complaint or a
suppressed address moves the card to **Falhou** and blocks further e-mails from it. Cards
that started in Gmail stay in Gmail. **Encaminhar para** copies every lead reply, and mail
sent to the sender address itself, to a person's mailbox.

Without a connected calendar, and with **Encaminhar para** filled in, the agent books by e-mail: it offers
working-hour times not yet taken by another lead on the same page, and mails an `.ics` invitation to the
lead and to that person. It cannot see the person's own appointments; connect Google
Agenda for that. Cards that were waiting for a calendar need **Rodar agora**, one by one.

### E-mail look

The board's e-mails use the client's own theme: colours, logo, corners and type come from
**Tema → Aparência**. **Tema → Editar e-mails** has the rest, with a live preview: the signature,
the footer, and the title and closing of each template (first contact, reminder, reply, booking
link, meeting invitation, notice to your team). It is stored in `theme.email` and published with Aparência.
The agent writes only the message. Every e-mail also carries a plain-text version, and turning the look off
sends only that. Gmail and Outlook do not draw SVG logos: without a PNG or JPG, the client's initial
is shown. Plugins get the same templates with `renderEmail` from the SDK. Calendar invitations
sent by Google itself keep Google's look.

## Costs and limits

**Resumo** and **Uso e custo** show messages, model calls, tokens (and how much came
from cache) and cost for the current month. When a client reaches its monthly budget,
the bot answers a fixed message without calling the model until the month turns or the
budget is raised in **Política**.

## Licence and edition

**Configuração da rede → Licença e edição** (`#/g/licenca`) shows the edition, the licensee,
the expiry date (and "em período de tolerância" after it), the problem with the key if there
is one, two meters (projects and agents, "sem limite" when the edition has no cap) and the
features the edition unlocks. Everyone with network access can read it.

With `policy.global.edit` you can paste a key and **Salvar chave**, or **Remover chave**
(asks first). Without a key the installation runs as Community. See
[editions.md](editions.md) for the caps and the key format.

When a create or save is refused for going past a cap (HTTP 402), the toast shows the server
message followed by "veja Licença e edição". On **Visão geral**, a notice appears next to
**Novo cliente** when the project cap is reached.

## Emergency stop

Pausing a client (header → Pausar) stops its channels. For the whole platform, an
operator creates the `KILL` file on the server: every client stops answering at once.
