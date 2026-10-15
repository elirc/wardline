import { Prisma, type ConsentKind, type ConsentStatus, type Db } from '@wardline/db';

export interface ConsentRow {
  id: string;
  kind: ConsentKind;
  status: ConsentStatus;
  effectiveAt: Date;
  note: string | null;
  recordedBy: string | null;
  recordedAt: Date;
  /** Whether it is the row that counts for its kind at this moment. */
  current: boolean;
}

export interface NewConsent {
  clinicGroupId: string;
  patientId: string;
  kind: ConsentKind;
  status: ConsentStatus;
  /** An ISO moment. When left out, the moment the row is added, by the database's clock. */
  effectiveAt?: string;
  note?: string;
  recordedBy: string | null;
}

// These are raw SQL because "has passed" is judged by the database's clock. Every API server
// then agrees on which row counts, however its own clock is set. The scoped client does not
// see raw SQL, so the group filter is written out in each query.

// The moment the statement began, and not `now()`, which stands still for a whole transaction.
// A caller in a long transaction sees rows committed since it began, and with `now()` it
// would take a withdrawal made a moment ago for one that is not in force yet.
const PRESENT = Prisma.sql`statement_timestamp()`;

// What decides between the rows of one kind: the newest moment, then the row added last.
// IDs are uuidv7, so the higher one is the later one.
const NEWEST_FIRST = Prisma.sql`c.effective_at DESC, c.id DESC`;

/** Every consent row of one patient, newest added first, with the current ones marked. */
export function listConsents(db: Db, clinicGroupId: string, patientId: string) {
  return db.$queryRaw<ConsentRow[]>`
    SELECT c.id,
           c.kind::text AS kind,
           c.status::text AS status,
           c.effective_at AS "effectiveAt",
           c.note,
           c.recorded_by AS "recordedBy",
           c.created_at AS "recordedAt",
           (c.effective_at <= ${PRESENT} AND row_number() OVER (
             PARTITION BY c.kind ORDER BY (c.effective_at <= ${PRESENT}) DESC, ${NEWEST_FIRST}
           ) = 1) AS current
    FROM consents c
    WHERE c.clinic_group_id = ${clinicGroupId}::uuid AND c.patient_id = ${patientId}::uuid
    ORDER BY c.id DESC`;
}

/** The row that counts for one kind right now, if there is one. Served by the table's index. */
export async function currentConsent(
  db: Db,
  clinicGroupId: string,
  patientId: string,
  kind: ConsentKind,
): Promise<Pick<ConsentRow, 'id' | 'status'> | null> {
  const rows = await db.$queryRaw<Pick<ConsentRow, 'id' | 'status'>[]>`
    SELECT c.id, c.status::text AS status
    FROM consents c
    WHERE c.clinic_group_id = ${clinicGroupId}::uuid
      AND c.patient_id = ${patientId}::uuid
      AND c.kind = ${kind}::consent_kind
      AND c.effective_at <= ${PRESENT}
    ORDER BY ${NEWEST_FIRST}
    LIMIT 1`;
  return rows[0] ?? null;
}

/** Adds a row and returns its ID. */
export async function insertConsent(db: Db, consent: NewConsent): Promise<string> {
  const { clinicGroupId, patientId, kind, status, effectiveAt, note, recordedBy } = consent;
  // The column keeps milliseconds and PostgreSQL rounds to them. Rounded up, a row that
  // takes effect "now" could lie in the future for the statement that reads it back.
  const rows = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO consents
      (clinic_group_id, patient_id, kind, status, effective_at, note, recorded_by)
    VALUES (
      ${clinicGroupId}::uuid,
      ${patientId}::uuid,
      ${kind}::consent_kind,
      ${status}::consent_status,
      coalesce(${effectiveAt ?? null}::timestamptz, date_trunc('milliseconds', ${PRESENT})),
      ${note ?? null},
      ${recordedBy}::uuid
    )
    RETURNING id`;
  return rows[0]!.id;
}
