# AgentPress Enterprise support agreement (template)

> **DRAFT. Not legal advice. A lawyer must review this text before anyone signs it.** It has blanks
> in square brackets. Fill every blank, remove what does not apply, and have the final text checked
> under the law that governs the agreement. This repository sets no price, no response time and no
> number: they are written in each signed agreement.

Product page: [../enterprise.md](../enterprise.md).

This agreement is made on [START DATE] between [PROVIDER LEGAL NAME], [PROVIDER ID AND ADDRESS]
("Provider"), and [CUSTOMER], [CUSTOMER ID AND ADDRESS] ("Customer").

## 1. Definitions

- **Software**: AgentPress Core, as published by the Provider under the Apache License 2.0, in the
  versions listed in clause 4.
- **Enterprise code**: the folder `ee/` of the Software, under its own licence (`ee/LICENSE`).
- **Licence key**: the signed key the Provider issues to the Customer under clause 8.
- **Installation**: one running copy of the Software, with its database, operated by the Customer.
- **Incident**: a report by the Customer that the Software does not behave as its documentation says.

## 2. Scope

The Provider gives the Customer, during the term:

1. a licence key with the caps and features in clause 8;
2. support for the Software through the channels in clause 6;
3. security fixes for the versions in clause 4;
4. [HELP TO INSTALL, CONFIGURE AND UPGRADE: INCLUDED / PAID BY THE HOUR AT [HOURLY RATE]];
5. [OTHER SERVICES, OR "NONE"].

## 3. Severity levels

The Customer proposes a level when it reports an incident. The Provider confirms or changes it,
with a reason.

| Level | Meaning | First response | Update every |
|---|---|---|---|
| P1 | [DEFINITION, for example: production is down and there is no workaround] | [RESPONSE TIME P1] | [UPDATE INTERVAL P1] |
| P2 | [DEFINITION, for example: a main function is broken, a workaround exists] | [RESPONSE TIME P2] | [UPDATE INTERVAL P2] |
| P3 | [DEFINITION, for example: a minor defect or a question] | [RESPONSE TIME P3] | [UPDATE INTERVAL P3] |

"First response" means a person from the Provider has read the report and answered it. It does not
mean the problem is solved. Times run [DURING SUPPORT HOURS: [SUPPORT HOURS AND TIME ZONE] / AT ALL
TIMES]. Public holidays: [HOLIDAY CALENDAR].

## 4. Versions covered

- Support: [THE CURRENT MINOR VERSION / VERSIONS NAMED HERE].
- Security fixes: the current minor of the current major and [OLDER VERSIONS NAMED, WITH END DATES].
- A fix may need the Customer to upgrade to a newer patch version of a covered line.
- The Provider may end the support of a version after [NOTICE PERIOD] written notice.

## 5. What is excluded

Unless a written annex says otherwise, this agreement does not cover:

- code the Customer or a third party wrote, including plugins, blueprints and changes to the core;
- the Customer's identity provider, network, servers, database and model providers;
- a version not listed in clause 4, or a build the Customer modified;
- hosting, backups and operation of the Installation;
- legal compliance of the Customer's use, including data protection law;
- training, unless clause 2 lists it.

## 6. Channels and contacts

- Support channel: [PRIVATE CHANNEL AND ADDRESS].
- The Customer names up to [NUMBER OF CONTACTS] people who may open incidents: [CONTACT LIST].
- The Provider names a contact for the account: [PROVIDER CONTACT].
- A report includes the version, the steps to reproduce, and logs with secrets removed. The
  Customer never sends a licence private key, an API key, a password or personal data of its own
  users.
- A security vulnerability is reported privately, as `SECURITY.md` says, and is not sent through
  public channels.

## 7. Term and renewal

- The agreement starts on [START DATE] and lasts [TERM].
- It renews for [RENEWAL PERIOD] unless one party gives [NOTICE PERIOD] written notice before the
  end of the term.
- Fees and payment: [FEES, CURRENCY, PAYMENT TERMS: SET IN ANNEX A].
- Either party may end the agreement for a serious breach that is not fixed within [CURE PERIOD]
  after written notice.
- On the end, clause 8 explains what happens to the key. Nothing in the Customer's Installation is
  deleted by the Provider.

## 8. The licence key

- The Provider issues a key for the Customer, named [LICENSEE NAME IN THE KEY].
- The key sets: projects [PROJECT CAP OR "NO CAP"], agents [AGENT CAP OR "NO CAP"], features
  [FEATURES], and an end date of [KEY END DATE].
- The key works offline. It may be used on [NUMBER OF INSTALLATIONS OR "THE CUSTOMER'S
  INSTALLATIONS"], for the Customer's own use and that of [AFFILIATES, OR "NO AFFILIATES"].
- The Customer keeps the key secret and does not share it outside the Customer. If it leaks, the
  Customer tells the Provider, who may issue a new key.
- Keys are not revoked before their end date. The software allows a grace period of 14 days after it.
  After that the Installation runs as Community, with the Community caps.
- The Enterprise code is under `ee/LICENSE`. Production use needs a valid key or this agreement.
- Everything outside `ee/` stays under the Apache License 2.0, whatever this agreement says.

## 9. Confidentiality

- "Confidential information" is what one party gives the other and marks or describes as
  confidential, including the terms of this agreement, the key and non-public security reports.
- The receiving party uses it only for this agreement, protects it as it does its own, and does not
  share it except with advisers and staff who need it and are bound by the same duty.
- This does not cover information that is public, already known, independently developed or
  required by law or a court to be disclosed. The receiving party then warns the other first when
  the law allows.
- The duty lasts [CONFIDENTIALITY PERIOD] after the end of the agreement.

## 10. Liability

- [LIABILITY CAP: FOR EXAMPLE, A MULTIPLE OF FEES PAID IN THE LAST [PERIOD] MONTHS: [CAP]].
- [EXCLUDED LOSSES, FOR EXAMPLE INDIRECT LOSS AND LOST PROFIT].
- [WHAT THE CAP DOES NOT LIMIT, AS THE LAW REQUIRES].
- The Software is provided as the Apache License 2.0 says. This agreement adds the services listed in
  clause 2 and nothing else.

## 11. Data protection

[IF THE PROVIDER WILL EVER SEE PERSONAL DATA, WRITE THE ROLES, THE PURPOSE AND A DATA PROCESSING
ANNEX. IF IT WILL NOT, SAY SO: "THE PROVIDER DOES NOT ACCESS THE CUSTOMER'S INSTALLATION OR DATA."]

## 12. General

- Governing law: [GOVERNING LAW]. Courts or arbitration: [FORUM].
- Changes are valid only in writing, signed by both parties.
- Notices go to [NOTICE ADDRESSES].
- This text and its annexes ([ANNEX LIST]) are the whole agreement.

Signed on [SIGNATURE DATE].

[PROVIDER LEGAL NAME], by [NAME AND TITLE]: ______________________

[CUSTOMER], by [NAME AND TITLE]: ______________________
