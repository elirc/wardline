# 4. Audit before the response, and time-limited break-glass

Status: accepted

## Context

Clinics must be able to answer "who looked at this record?" and trust the answer. Clinicians
sometimes need a record they cannot normally open, and refusing them outright is not
acceptable. Reads far outnumber writes.

## Options for recording reads

1. **Queue them.** Fast. Events are lost if the process dies or Redis is down.
2. **Database triggers.** Cannot be forgotten, but PostgreSQL has no trigger for reads.
3. **Insert before responding.** Costs one insert per read.

## Decision

Option 3. Services call `AuditService.record` for every read and write of patient data.

- A write is audited in the same transaction as the change. Neither exists without the other.
- A read is audited before the response is sent. If the insert fails, the request fails.
- What was shown or refused stays on record whatever happens next. Inside a transaction the
  entry is held. If the transaction commits, the entry is its last write and commits with it,
  so a job cannot pass data on without it. If the transaction rolls back, the entry is written
  afterwards, on the connection the transaction gave back. So a service may read a patient,
  fail, and name the patient in its error, and one request never holds two connections.
- A search or list writes one event with the IDs it returned. Opening a record writes one event
  with the field groups it showed.
- Refused attempts are recorded too. A refusal for a missing permission names the permission
  and the request. A refusal for one patient also names the patient. An ID that is no patient
  of the caller's clinic group is recorded as the ID that was asked for, in the caller's
  group, and the answer does not say whether it exists elsewhere.
- Events hold field names, never values. Past values are in `patient_record_versions`, which
  has its own permission.
- A change to who has access says what changed. "Managed a staff member" does not tell a
  reviewer which role was given or taken, so such an event carries a `detail`: a flat object
  of codes and IDs, such as `{ change: 'given', role: 'nurse', clinicId }`. One table,
  `AUDIT_DETAILS`, lists for each action the keys a detail may have, and for each key the
  codes it may hold or that it holds an ID. The type comes from that table, and the service
  holds every detail against it again before writing: an unknown key, a code that is not
  listed, or an ID that is not a UUID is refused. It is not a place for free text. A patient
  is named in `patient_id`, never in `detail`.
- The application's database role can insert and select audit rows, and cannot change them.
- The table is partitioned by month, so old months can be archived without a large delete.
  The worker keeps the partitions three months ahead, and raises an alarm when a row is in
  the default partition. See [the data model](../data-model.md).
- The log is read through `GET /audit-events`, about one patient or one account and for at
  most 92 days. Entries come back with IDs and no names, and each search is an event too.

Break-glass opens one patient to one clinician for 60 minutes, read-only, with a reason. An
admin is told at once and must review it. The full rules are in the
[permissions matrix](../permissions-matrix.md#break-glass).

## Consequences

- An audit outage stops people from reading records. We prefer that to untracked access.
- Each record view costs an extra insert, which we expect to add a few milliseconds.
- A new read path has to call the audit service. Nothing in the database forces it to.
- The log can hold a read whose request failed afterwards. An entry too many is the cheaper
  mistake.
- Holding an entry works only in transactions started through `Database.transaction`. In any
  other transaction `recordAlways` fails, so a job that walks every group cannot read a
  patient inside one until the platform has a transaction of that kind for it.
- A database administrator can still alter rows. Tamper-evident storage is out of scope.
