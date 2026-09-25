# Decisions log

Smaller calls that did not need an [ADR](adr/README.md), newest last. If one turns out to be
wrong, add a new entry and leave the old one in place.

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
