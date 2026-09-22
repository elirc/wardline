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

- A write is audited in the same transaction as the change.
- A read is audited before the response is sent. If the insert fails, the request fails.
- A search or list writes one event with the IDs it returned. Opening a record writes one event
  with the field groups it showed.
- Refused attempts are recorded too. A refusal for a missing permission names the permission
  and the request. A refusal for one patient also names the patient.
- Events hold field names, never values. Past values are in `patient_record_versions`, which
  has its own permission.
- The application's database role can insert and select audit rows, and cannot change them.
- The table is partitioned by month, so old months can be archived without a large delete.

Break-glass opens one patient to one clinician for 60 minutes, read-only, with a reason. An
admin is told at once and must review it. The full rules are in the
[permissions matrix](../permissions-matrix.md#break-glass).

## Consequences

- An audit outage stops people from reading records. We prefer that to untracked access.
- Each record view costs an extra insert, which we expect to add a few milliseconds.
- A new read path has to call the audit service. Nothing in the database forces it to.
- A database administrator can still alter rows. Tamper-evident storage is out of scope.
