# Scout agents: tenders and prospecting

Two agents shipped as plugins that look outside on their own. They are examples of a pattern, built for
Brazilian sources (the PNCP portal, OpenStreetMap, company sites). To build one of your own, follow
[extending/scheduled-agent.md](extending/scheduled-agent.md). Both follow the same shape:

1. **Code finds.** A scheduled job reads a public source a little at a time and stores each
   item once in `press_findings`.
2. **Code filters.** Deadline, state, value, keywords, opt-outs. No model call.
3. **The model judges**, in batches, through typed tools. It has a rubric, no e-mail tool and
   no network of its own. External text is data.
4. **Code acts** on the stored verdict.

The agent works on one standing card in the board (`standingCard` in the SDK).
The card sleeps until there is something to judge, so a quiet day costs nothing. Every run has
its trace and cost there. Moving the card to Feito or Falhou pauses the scout; Aguardando resumes it.
A batch is offered twice at most, so a model that never answers cannot loop.

## `tenders` (Radar de licitações)

Source: the open-data API of the [PNCP](https://pncp.gov.br) (`/api/consulta`). It reads everything published since
the last complete sweep (three days back the first time), two pages per minute because the portal is slow and drops
bursts. A sweep takes one to three hours and a new one starts `scan_hours` later; it resumes where it stopped.

- Matches go in one e-mail to `alert_to` (default: `resend_forward_to` of Reuniões), through Resend.
- A notice the agent failed to judge is mailed too, marked as not evaluated: a missed tender costs more.
- No answer from the portal for 24 hours is reported by e-mail. Silence means nothing new.
- Links, values and dates come from the portal's fields. The model writes only the reason.

Limits: bids outside the PNCP (some state-owned companies) and later changes to a notice are not seen.

## `prospecting` (Prospecção)

Sources: OpenStreetMap (Nominatim and Overpass, data © OpenStreetMap contributors, ODbL) and the
`sites` you list. Then the home and contact pages of each company.

- Kept: the generic mailbox the company publishes on its own domain (`contato@`, `comercial@`).
  Never a person's address, free mail or a guessed address.
- Skipped: sites whose `robots.txt` refuses, sites that ask for no commercial mail, contacts already in
  Leads or removed from it.
- An approval needs a sentence copied from the site. Code checks that it is there.
- An approved company becomes a lead and a card of the SDR, at most `per_day`, on weekdays from 9h to 18h.
- `auto_send` off (default): each card waits for **Rodar agora**. On: the SDR writes on its own.
- One e-mail and one reminder. "parar" and the like remove the contact without a model call.

**Prospects never go through Resend.** Its [acceptable use policy](https://resend.com/legal/acceptable-use)
forbids mail to people who did not opt in, and breaking it can close the account that also carries alerts and
replies to real leads. They leave by the Gmail connected in Reuniões, or wait. Google also acts against unwanted
bulk mail: keep `per_day` low and prefer an account on a domain that is not your main one.

LGPD: the e-mail says where the contact was found and how to leave. Have your legal basis (usually legitimate
interest) written down before turning `auto_send` on.

## Evals

No labelled eval suite for the scouts ships yet. `test/scouts.test.mjs` tests their plugin code
without a model. Write a suite for your own scouts
([extending/evals.md](extending/evals.md)) and run it after changing an instruction or a model.
