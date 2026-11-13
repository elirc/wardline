# Permissions matrix

Status: accepted.

This page is the specification. The code holds the same table in `packages/permissions`, and
a test reads the tables below and fails if the two differ. A second test,
`apps/api/test/permissions/routes.spec.ts`, lists every route with the permission it needs,
fails when the server has a route that the list does not, and calls each route as each role.
Change this page and the code in the same pull request, and add a new route to that list.

## Roles

| Column | Role | Held where |
| --- | --- | --- |
| PHY | Physician | Per clinic |
| NUR | Nurse | Per clinic |
| FD | Front desk | Per clinic |
| BIL | Billing | Per clinic |
| CA | Clinic admin | Per clinic |
| SA | System admin | Wardline's own operations staff. They open a session in one clinic group at a time |
| PAT | Patient | Their own portal account |

A person can hold several roles, at one clinic or at different ones. At each clinic they may
do whatever any of their roles there allows. A role at one clinic gives nothing at another.

## Cells

| Cell | Meaning |
| --- | --- |
| `clinic` | At clinics where the person holds this role. For patient data: patients registered at such a clinic |
| `group` | Anywhere in the clinic group |
| `own` | A patient's own record, or a row the staff member created |
| `-` | Refused |

**Break-glass** is `yes` where a physician or nurse can reach beyond `clinic` with an open
break-glass grant. See [the rules below](#break-glass).

## Patient record

Reading is split into field groups. The API leaves out groups the role may not read and lists
their names in `withheld`.

| Permission | PHY | NUR | FD | BIL | CA | SA | PAT | Break-glass |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `patient:search` | group | group | group | clinic | clinic | - | - | no |
| `patient:create` | - | - | clinic | - | - | - | - | no |
| `patient:read` | clinic | clinic | clinic | clinic | clinic | - | own | yes |
| `patient:update` | - | - | clinic | - | - | - | - | no |
| `patient:restrict` | - | - | - | - | clinic | - | - | no |
| `patient.contact:read` | clinic | clinic | clinic | clinic | clinic | - | own | yes |
| `patient.contact:update` | - | - | clinic | - | - | - | own | no |
| `patient.demographics:read` | clinic | clinic | clinic | - | - | - | own | yes |
| `patient.demographics:update` | - | clinic | clinic | - | - | - | - | no |
| `patient.insurance:read` | - | - | clinic | clinic | - | - | own | no |
| `patient.insurance:update` | - | - | clinic | clinic | - | - | - | no |
| `patient.allergies:read` | clinic | clinic | - | - | - | - | - | yes |
| `patient.allergies:update` | clinic | clinic | - | - | - | - | - | no |
| `patient.history:read` | clinic | clinic | clinic | clinic | clinic | - | - | yes |

- `patient:read` covers name, date of birth, record number and status. Demographics are sex
  and preferred language.
- `patient:search` returns name, date of birth, record number and clinic names only. It spans
  the group for three roles so that the front desk does not register someone twice, and so
  that a clinician can find a patient before using break-glass.
- `patient.history:read` shows past versions, limited to the field groups the person may read.
- Whoever holds `patient.insurance:read` can list the payers of the clinic group, which a
  policy names. The list has names and codes only, and nothing about a patient.

## Visits and notes

| Permission | PHY | NUR | FD | BIL | CA | SA | PAT | Break-glass |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `visit:read` | clinic | clinic | clinic | clinic | clinic | - | own | yes |
| `visit:open` | clinic | clinic | - | - | - | - | - | no |
| `visit:complete` | clinic | - | - | - | - | - | - | no |
| `visit-note:read` | clinic | clinic | - | - | - | - | - | yes |
| `visit-note:create` | clinic | clinic | - | - | - | - | - | no |
| `visit-note:update` | own | own | - | - | - | - | - | no |
| `visit-note:sign` | own | own | - | - | - | - | - | no |
| `attachment:read` | clinic | clinic | - | - | - | - | - | yes |
| `attachment:create` | clinic | clinic | - | - | - | - | - | no |
| `attachment:void` | own | own | - | - | - | - | - | no |

- `visit:read` covers the date, clinic, provider, status and service codes. Note text always
  needs `visit-note:read`, and no visit route carries it.
- Reading a visit follows the patient: whoever reaches the patient reads their visits at
  every clinic. Opening and completing also need the role at the clinic of the visit.
- `GET /appointments/:id/visit` tells whoever may read the appointment whether it has a
  visit, with the status and the times. It needs `appointment:read` and follows its rule.
- A signed note cannot change. Its author adds a new note that amends it.

## Orders and results

| Permission | PHY | NUR | FD | BIL | CA | SA | PAT | Break-glass |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `order:read` | clinic | clinic | - | - | - | - | - | yes |
| `order:draft` | clinic | clinic | - | - | - | - | - | no |
| `order:sign` | clinic | - | - | - | - | - | - | no |
| `order:cancel` | clinic | - | - | - | - | - | - | no |
| `lab-result:read` | clinic | clinic | - | - | - | - | own | yes |
| `lab-result:release` | clinic | - | - | - | - | - | - | no |

- Patients see a result only after a physician releases it.

## Scheduling

| Permission | PHY | NUR | FD | BIL | CA | SA | PAT | Break-glass |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `availability:read` | clinic | clinic | clinic | - | clinic | - | group | no |
| `availability:update` | own | - | - | - | clinic | - | - | no |
| `appointment:read` | clinic | clinic | clinic | clinic | clinic | - | own | no |
| `appointment:book` | clinic | clinic | clinic | - | - | - | own | no |
| `appointment:reschedule` | clinic | clinic | clinic | - | - | - | own | no |
| `appointment:cancel` | clinic | clinic | clinic | - | - | - | own | no |
| `appointment:check-in` | - | clinic | clinic | - | - | - | - | no |
| `waitlist:manage` | - | clinic | clinic | - | - | - | own | no |
| `appointment-type:manage` | - | - | - | - | clinic | - | - | no |
| `provider:manage` | - | - | - | - | clinic | - | - | no |

- Patients see open slots and a provider's weekly hours, not the full calendar or the times a
  provider is away. They can book only the appointment types marked as bookable online, and
  see no others.
- For staff, `clinic` on the appointment rows means the clinic of the appointment, and the
  patient has to be within their reach as well. A patient is booked only at a clinic where
  they are registered.
- A clinic's schedule is for staff. Patients read their own appointments one by one or as
  their own list.
- Confirming an appointment needs `appointment:book`. Recording a no-show needs
  `appointment:check-in`, and is possible only after the start. The audit log names them
  `appointment:confirm` and `appointment:no-show`.
- Once its start has passed, an appointment can no longer be cancelled, moved or confirmed,
  by staff or by the patient. It is checked in, or recorded as a no-show.
- A patient is checked in from the first moment of the appointment's day at the clinic, and
  not on a day before. Nothing takes a check-in back.
- A physician changes their own hours and exceptions, at clinics where they are a physician.
- Appointment types are one list for the whole clinic group. An admin of any of its clinics
  can change it.
- Whoever holds `availability:read` can list providers and appointment types, and search for
  open slots.
- `provider:manage` makes a staff member bookable. The person must be a physician or a nurse
  at a clinic where the admin holds that role. It is kept in the audit log.
- A provider is given hours, and offered in slot search, only at clinics where they are a
  physician or a nurse, and only for the dates of that role. Another role there does not count.

## Billing

| Permission | PHY | NUR | FD | BIL | CA | SA | PAT | Break-glass |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `charge:read` | - | - | - | clinic | clinic | - | - | no |
| `charge:update` | - | - | - | clinic | - | - | - | no |
| `claim:read` | - | - | - | clinic | clinic | - | - | no |
| `claim:submit` | - | - | - | clinic | - | - | - | no |
| `statement:read` | - | - | clinic | clinic | clinic | - | own | no |
| `statement:issue` | - | - | - | clinic | - | - | - | no |
| `payment:take` | - | - | clinic | clinic | - | - | own | no |
| `payment:refund` | - | - | - | clinic | - | - | - | no |

- For charges and claims, `clinic` means the clinic of the visit, and the patient has to be
  within the person's reach as well.
- Changing a charge and voiding it both need `charge:update`, and are possible until the
  visit's claim is submitted. The audit log names voiding `charge:void`.
- Correcting a rejected claim needs `claim:submit`: the correction is a draft on its way to
  being submitted. The audit log names it `claim:correct`.
- Nobody holds a permission to make a charge or a claim. The system makes them when a visit is
  completed, and the audit log names that `charge:create` and `claim:create`.

## Messages, privacy and audit

| Permission | PHY | NUR | FD | BIL | CA | SA | PAT | Break-glass |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `message:read` | clinic | clinic | - | - | - | - | own | no |
| `message:send` | clinic | clinic | - | - | - | - | own | no |
| `consent:read` | clinic | clinic | clinic | - | clinic | - | own | yes |
| `consent:record` | - | clinic | clinic | - | - | - | own | no |
| `break-glass:open` | group | group | - | - | - | - | - | no |
| `break-glass:review` | - | - | - | - | clinic | - | - | no |
| `audit-event:search` | - | - | - | - | clinic | group | - | no |

- System admins see patients in the audit log by ID only.
- Nobody can review their own break-glass grant, whatever roles they hold.

## Administration and reports

| Permission | PHY | NUR | FD | BIL | CA | SA | PAT | Break-glass |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `clinic:read` | group | group | group | group | group | group | group | no |
| `clinic:update` | - | - | - | - | clinic | group | - | no |
| `clinic.time-zone:update` | - | - | - | - | - | group | - | no |
| `staff:read` | clinic | clinic | clinic | clinic | clinic | group | - | no |
| `staff:manage` | - | - | - | - | clinic | group | - | no |
| `service-client:manage` | - | - | - | - | - | group | - | no |
| `partner-connection:manage` | - | - | - | - | - | group | - | no |
| `report.operations:read` | - | - | - | - | clinic | - | - | no |
| `report.claims-ageing:read` | - | - | - | clinic | clinic | - | - | no |

- `clinic:update` covers a clinic's name, phone and address. Its time zone needs
  `clinic.time-zone:update` as well: every date at the clinic is read in that zone, the last
  day of a role included.
- Nobody can change their own roles or end their own work, whatever roles they hold.
- A clinic admin gives and takes away roles only at clinics they run. There they may give any
  of the five clinic roles, clinic admin included. A request that also names another clinic is
  refused as a whole.
- Ending someone's work ends all their roles, so it needs `staff:manage` at every clinic where
  the person holds one. Only a system admin can do it to someone who holds no role, or who
  has already left.
- What a person may manage is read again inside the change, after the changes that were
  ahead of it. A clinic admin therefore cannot take away a clinic's last admin: they are one
  themselves, and cannot change their own roles. A system admin can, and can name a new one.
- `staff:read` shows a colleague's roles only at clinics the reader works at. The address a
  person signs in with is shown only to those who hold `staff:manage` over them.
- Operations reports are clinic utilisation and no-show rates. Reports contain counts and
  totals, never patient names.

## Break-glass

Break-glass is for a clinician who needs a record they cannot normally open. It covers
patients registered only at other clinics in the group, and patients marked as restricted.

1. The physician or nurse picks a reason and writes an explanation of at least 20 characters.
2. A grant opens for one patient and one account, and ends after 60 minutes.
3. While it is open, the rows marked `yes` above work for that patient. It allows reading
   only. It never reaches another clinic group.
4. Every read under the grant is audited with the grant's ID.
5. Admins at the patient's clinics are notified at once, and one of them must review the grant.

Two situations change the `clinic` rule for clinicians:

- **Sharing consent.** If the patient agreed to share their record across the group,
  physicians and nurses at any clinic in the group can read it without break-glass.
- **Restricted patients.** Only physicians and nurses on the patient's care team keep access
  to notes, attachments, allergies, orders and results. The clinic admin who restricts the
  record names that team. Other clinicians need break-glass, even with sharing consent.

## Callers that are not people

| Caller | How it proves itself | What it may do |
| --- | --- | --- |
| Partner systems | Signed webhook | Update the order or claim that Wardline sent them |
| Service clients | API key, stored hashed | Only `availability:read`, `clinic:read` and the `report.*` permissions |
| Worker jobs | Run inside the system | Act as `system`, and appear that way in the audit log |
