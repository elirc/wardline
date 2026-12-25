# Domain map

Status: accepted.

Ten domains, each with one owner. An owner is the default reviewer for their domain, keeps
its tables, and decides what it exposes to others. The people are introduced in the
[delivery plan](delivery-plan.md#team).

```mermaid
flowchart TB
  subgraph foundation [Used by every domain]
    identity[Identity]
    clinics[Clinics]
    privacy[Privacy and audit]
  end
  scheduling[Scheduling]
  subgraph recordsDomain [Records]
    patients[patients]
    visits[visits]
  end
  orders[Orders]
  billing[Billing]
  portal[Portal]
  notifications[Notifications]
  reporting[Reporting]

  scheduling -- checks the patient --> patients
  visits -- opens from an appointment --> scheduling
  visits --> patients
  orders -- belongs to a visit --> visits
  orders --> patients
  portal -- reads through services --> scheduling
  portal --> patients
  portal --> visits
  portal --> orders
  portal --> billing
  visits -.->|visit.completed| billing
  billing -- insurance details --> patients
  billing -- what the visit was for --> visits
  notifications -- how to reach the patient --> patients
  notifications -- is it still booked --> scheduling
  scheduling -.->|appointment events| notifications
  orders -.->|result.released| notifications
  billing -.->|claim and statement events| notifications
  scheduling -.->|appointment events| reporting
```

Solid arrows are direct calls to another domain's service. Dotted arrows are events. Records
is one domain with two modules, `patients` and `visits`. As a single module it would both
call Scheduling and be called by it.

| Domain | Owner | Owns these tables | Publishes |
| --- | --- | --- | --- |
| Identity | Yuki Tanabe | `accounts`, `sessions`, `mfa_factors`, `password_resets`, `service_clients`, `service_client_keys` | `account.locked`, `account.mfa-code-requested`, `account.password-reset-requested` |
| Clinics | Yuki Tanabe | `clinic_groups`, `clinics`, `staff_members`, `staff_assignments` | `staff.assignment-changed` |
| Scheduling | Rafael Monteiro | `providers`, `provider_availability`, `availability_exceptions`, `appointment_types`, `appointments`, `waitlist_entries`, `waitlist_offers` | `appointment.booked`, `.rescheduled`, `.cancelled`, `.no-show` |
| Records | Deepa Krishnan | `patients`, `patient_clinics`, `care_team_members`, `patient_contacts`, `payers`, `insurance_policies`, `allergies`, `visits`, `visit_notes`, `attachments`, `patient_record_versions` | `patient.registered`, `visit.completed` |
| Orders | Marcus Feld | `orders`, `prescription_items`, `lab_order_items`, `lab_results` | `order.signed`, `order.updated`, `result.released` |
| Billing | Oluwaseun Adeyemi | `service_codes`, `charges`, `claims`, `claim_lines`, `claim_events`, `statements`, `statement_lines`, `payments` | `claim.ready`, `claim.updated`, `statement.issued`, `payment.received` |
| Privacy and audit | Amira Nasser | `consents`, `break_glass_grants`, `audit_events` | `break-glass.opened` |
| Portal | Tomás Herrera | `message_threads`, `messages` | `message.sent` |
| Notifications | Tomás Herrera | `reminders`, `notifications`, `message_deliveries` | |
| Reporting | Lena Brandt | `report_clinic_days` | |

Ingrid Solberg owns the platform: `packages/*` except `ui`, the outbox, the webhook inbox,
`mock-partners`, Compose and CI. Caitlin Byrne owns `packages/ui` and the staff web shell.
Domain owners build their own screens.

## Rules between domains

1. **Call the service, not the tables.** No domain queries another domain's tables. Reporting
   is the one exception: its worker jobs may read any table, and never write outside
   `report_clinic_days`.
2. **Call when you need an answer now.** Booking needs to know that the patient exists.
3. **Publish when others should react.** Records does not know that billing exists.
4. **Events carry IDs and facts, not patient details.** A consumer that needs more asks the
   owning service.
5. **Direct calls never form a loop.** The foundation domains call nobody else. If one needs a
   fact, the caller passes it in. One exception inside the foundation: Clinics asks
   Identity to open the account of someone who is invited, and to close it and end its
   sessions when they leave. Identity calls nobody.
6. **Changing an event or a service signature needs both owners** on the pull request.

## Changes that need several owners

| Change | Owners | Sprint |
| --- | --- | --- |
| Completed visit creates charges, a claim and audit entries | Records, Billing, Privacy | 4 |
| Break-glass access covers records, orders and results | Privacy, Records, Orders | 4 |
| A cancelled appointment offers the slot to the waitlist | Scheduling, Notifications | 3 |
| A released result reaches the portal and sends a message | Orders, Portal, Notifications | 5 |
| Withdrawn SMS consent stops queued reminders | Privacy, Notifications | 5 |

## Words we use

| Word | Meaning |
| --- | --- |
| Clinic group | The tenant. An organisation that runs one or more clinics |
| Clinic | One location, with its own time zone |
| Provider | A staff member who can be booked |
| Appointment | A booked time |
| Visit | What happened at the clinic. It begins when a clinician opens a checked-in appointment |
| Order | A prescription or a lab request, kept as a record |
| Charge | One billable line from a visit |
| Claim | The charges for one visit, sent to the patient's insurer through the clearinghouse |
| Statement | What the patient still owes |
| Break-glass | Time-limited access to a record outside a clinician's clinics, with a stated reason |
