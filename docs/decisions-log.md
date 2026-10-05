# Decisions log

Smaller calls that did not need an [ADR](adr/README.md), newest last. If one turns out to be
wrong, add a new entry and leave the old one in place.

Numbers are handed out to engineers in blocks, so that two pull requests cannot take the same
one. Gaps in the numbering are normal.

| # | Decision | Why |
| --- | --- | --- |
| D1 | Versions are pinned as listed in [architecture](architecture.md#versions) | The newest TypeScript, NestJS, Prisma and React Router do not work with the rest of the toolchain or with Node 22.16 |
| D2 | Rebase merges only | A squash on GitHub makes the account that opened the pull request the author, and `git blame` would lose the engineer |
| D3 | Commit author dates follow the simulated calendar | The history then reads like a project. The README says so |
| D4 | CI proves that Compose works from a clean clone | The build machine has no Docker, and GitHub's runners do |
| D5 | `CODEOWNERS` entries point at the repository owner, with the engineer in a comment | Invented handles would be invalid, or would belong to strangers |
| D6 | Service codes, lab test codes and payers are invented | Real code sets have licences, and invented ones cannot be mistaken for real billing data |
| D7 | Two web apps instead of one | Patients never download staff code |
| D8 | Prescription items are free text | Structured drug data would invite dose checks, which are out of scope |
| D9 | The front desk does not see allergies | The brief left it open. Allergies are clinical, and booking does not need them |
| D10 | System admins cannot open patient records | They run the platform and have no reason to read a chart |
| D11 | `main` requires a pull request and passing CI, with required approvals at 0 during the team build and back to 1 at handover | Every pull request is opened from one GitHub account, and GitHub does not let an account approve its own. A different engineer still reviews each one in writing before it is merged |
| D12 | The worker is a second entry point of `apps/api`, not its own app | Both need every domain module. A separate app would have been one file that imports the other |
| D13 | `mock-partners` also stands in for the email and SMS providers | One service to run instead of two, and its front page shows every message |
| D14 | Event consumers run in a transaction that also marks the event as processed | Handling repeats is then the platform's job, and no consumer can forget it |
| D15 | Audit partitions are in the `audit` schema | Prisma would otherwise report each month as a table missing from its schema |
| D16 | Sign-in codes are made by the worker at the moment it sends them. The event carries only the account and session IDs | The outbox and the queues then never hold a code, readable or encrypted, and no new key has to be kept. The cost: if a send succeeds and its transaction does not, the person gets a code that does not work, followed by one that does |
| D17 | `GET /session` answers 403 `mfa-required` between the password and the code. The `/session` routes read the cookie themselves and are public to the access guard | Nothing about the account leaves before the second step, and the guard can refuse a half-open session everywhere without a list of exceptions |
| D18 | An operator signs in to the clinic group they want to work in, with the account they hold in the group `wardline-operations` | The matrix says a system admin works in one group at a time. The session records that group, and no route for switching is needed |
| D19 | Failed attempts are forgotten only after a complete sign-in, and a code that is used up counts as one failure | Someone who knows the password could otherwise sign in again and again for five new guesses at the code |
| D20 | Compose gives its network a fixed range, and the two web containers fixed addresses | The API believes `X-Forwarded-For` only from addresses it is told about, and port 3180 is published too |
| D21 | Every session ends after 12 hours, patients' included | ADR 7 gives patients only an idle limit. A session with no end at all is a risk on a shared family computer |
| D22 | `contracts` depends on `permissions` | `Me` lists permission names, and the web apps should get them as a type and not as strings |
| D23 | The access guard treats a missing `Authenticator` as "nobody is signed in" | The worker and tests of the platform alone have no identity module. Refusing everyone is the safe default |
| D24 | Reset links are made by the worker like sign-in codes (D16), work once for an hour, and using one ends a lock and makes an invited account active | Reading the mailbox is the proof of ownership in both cases, so an invitation can be the same link. A known address costs one insert more than an unknown one before the 202. We looked: it is about a millisecond, the route allows five requests a minute, and we leave it |
| D25 | The request log replaces the token in `/password-resets/<token>` | The contract puts the token in the path, and a link that was refused for a weak password is still usable by whoever reads the log |
| D26 | Replaces D19: every wrong code counts as a failure on the account, like a wrong password. Failures are still forgotten only after a complete sign-in | Counting only a used-up code let someone who knows the password stop at four guesses and sign in again for four more |
| D27 | Opening a session looks at the account again, under its row lock: still active, not locked, and the same password hash that was checked | The password check takes long enough for other sign-ins, or a password change, to finish beside it |
| D28 | A repeated job for a sign-in code is a new message with its own key, and the message says to use the newest | Each attempt makes a new code (D16). Under one key the provider could drop the second message and leave the person with a code that no longer works |
| D29 | A wrong password on a known account costs one short transaction more than on an unknown address. Accepted | Next to the password check it is a few milliseconds, and the sign-in limit makes it slow to measure |
| D30 | IPv6 callers are counted by their /64 | One subscriber usually holds the whole range |
| D31 | The hash of a reset link is committed by itself before the message is sent, and each try of the job sends its own link under its own key | A send can look failed after the provider took the message. That link is in a mailbox, so it has to work. Unlike codes (D28), several links can be good at once, so nobody has to know which is the newest |
| D32 | One reset message per account in two minutes, counted from `password_resets` in the worker. `password_resets.event_id` tells a repeated job from a new request | The limit per address does not protect one mailbox from many addresses, and it is gone when Redis is. Counting in the worker keeps the 202 the same for everyone. If several requests for one account are handled at the very same moment, more than one message can leave |
| D33 | `sendPasswordLink` is an invitation: its own wording, a link for seven days, and no two-minute limit. An invited person who asks on the sign-in page gets the ordinary one-hour link, which activates the account too | An invitation is often opened the next morning, and it comes from an admin, who may send it again at once |
| D34 | A transaction that writes to several identity tables writes to the account's row first | Sign-in took the account and then the factor, the second step took them the other way round, and two requests at once could wait for each other until PostgreSQL ended one with an error. One order everywhere means they queue |
| D40 | Each field group of a patient is edited at its own path: `PATCH /patients/:id/identity` and `/demographics` | A route declares one permission ([ADR 3](adr/0003-permissions.md)), and the two groups have different ones. A single path would have had to declare the wider of the two |
| D41 | A record number is `P` and eight random digits | A counter per clinic group would need a lock on every registration, and its numbers would show how many patients a group has |
| D42 | A read or a refusal inside a transaction is held by `AuditService.recordAlways`. It commits with the transaction, or is written after the rollback | The entry has to stay when the transaction rolls back ([ADR 4](adr/0004-audit-and-break-glass.md)). Writing it on a second connection meanwhile would stall the pool as soon as that many requests did it at once |
| D43 | Patient search matches parts of words, with or without the preferred name, and sorts by name | The front desk types the start of a name. Matching misspelt names can come later and use the same trigram index |
| D44 | The patients module reads clinic names from `clinics` in the same query as the patient | A search shows a name on every row, and a call per row to another service would be slower than the search. It reads the name and nothing else |
| D45 | `patient_record_versions` can only be added to by the application's database role | It holds what a record used to say, so it gets the same protection as the audit log |
| D56 | The page to go back to after sign-in travels in the router's state, not in the address, and only the same person is taken back | An address parameter can be made into a link that leaves the site. On a shared computer the next person starts on the first page |
| D57 | Sign-out clears the screen and the query cache only after the API has ended the session | If the request failed, the cookie would still open everything while the screen said otherwise. The person is told they are still signed in |
| D58 | The chosen clinic is kept in `localStorage` under the account ID, and stays after sign-out | It is an ID and not patient data, and a shared computer then remembers the clinic of each person |
| D59 | The sign-in page has one message for a wrong group, address or password and for a locked account | The API answers them alike, so that nobody can learn which accounts exist. The message says that five wrong passwords lock an account |
| D50 | `PUT /staff/:id/assignments` replaces a person's roles clinic by clinic, and leaves clinics it does not name alone | A clinic admin sees and manages only their own clinics. A request that had to list every role would make them send, and so be able to drop, roles they cannot see |
| D51 | Taking a role away sets `ends_on` to the day before today at the clinic, and keeps the row | The table has one row per person, clinic and role, and `ends_on` is the last day a role applies. The role stops at the next request, and a role that comes back reopens its row |
| D52 | A clinic admin can end someone's work only when all of that person's roles are at clinics the admin runs | Leaving ends every role and closes the account. Otherwise an admin at one clinic could remove a person from another |
| D53 | Changes to one person's roles take that person's row first, and so run one after the other | "All their roles are at my clinics" must still be true when the change is saved. Without this, a role given at another clinic at the same moment would survive on a closed account |
| D54 | Changes to roles, and refused attempts, go to the audit log, although staff are not patients | Who gave whom access is the first question after a privacy incident. The entry names the person and the clinic, not the roles |
| D55 | The staff list shows sign-in addresses only to those who manage the person | Colleagues need names and roles. An address is half of a sign-in, and five wrong passwords lock an account |
