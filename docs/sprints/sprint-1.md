# Sprint 1: people and access

28 September to 9 October 2026 (simulated dates).

Goal: staff sign in and register a patient. **Reached.** A browser test in CI signs in with a one-time
code, registers a patient, finds and edits them, and sees the change in the history.

## Shipped

| Ticket | What | Pull request |
| --- | --- | --- |
| WL-10 | Sign-in, sessions, mock MFA, lockout | #6 |
| WL-10 | Password reset by mock email | #10 |
| WL-11 | Clinics, staff, roles and invitations | #7 |
| WL-12 | Patient register: add, search, open, edit | #9 |
| WL-12 | History of a patient record | #11 |
| WL-13 | Contacts and insurance | #19 |
| WL-14 | Staff web: sign-in, reset, clinic switcher | #8 |
| WL-15 | Staff web: search, registration, the record | #24 |
| WL-16 | Small seed, and Playwright in CI | #12 |
| WL-16 | Every route called as every role | #21 |
| WL-16 | First browser journey | #30 |
| WL-17 | Audit entries say what changed | #17 |

WL-17 was not in the plan. The audit log could say that someone changed a role, but not which one.

## Slipped into sprint 2

- **Demo data for contacts and insurance.** The seed and the tables were built at the same time.
- **Clearer messages when two people edit one patient.** Review found cases where the screen said nothing.
- **Names in the history.** It shows "a member of staff", because the API only gives an account ID (WL-28).
- **A known patient at a second clinic.** The API has no route for it, so registering there makes a
  duplicate (WL-29).
- **How far each role reaches.** The route test proves who is let in. It does not yet prove that they stay
  in their own clinic.

## What we learned

- **Reviews found more than tests did.** Two examples: failed sign-ins arriving together could get past the
  lockout, and on a shared computer one person could see data that the browser kept from another.
- **One file blocked everybody.** Each pull request adds to the decisions log, so each merge put the others
  in conflict, and GitHub starts no checks on a conflicting branch. Numbers now come in blocks, and a script
  merges the log.
- **Two green pull requests can break each other.** #19 made a field required, and #24 had test data
  without it. Checks run again after the last rebase, and that is what caught it.
- **Approved work should not wait.** Some of sprint 2 was built early, and holding it back blocked booking.
  It merged before this sprint closed, so commit dates on `main` overlap.
