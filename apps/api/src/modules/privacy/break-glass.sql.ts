import { Prisma, type Db } from '@wardline/db';

const PRESENT = Prisma.sql`statement_timestamp()`;

export interface GrantRow {
  id: string;
  patientId: string;
  reasonCode: string;
  grantedAt: Date;
  expiresAt: Date;
}

export interface NewGrant {
  clinicGroupId: string;
  accountId: string;
  patientId: string;
  reasonCode: string;
  reasonText: string;
  minutes: number;
  reviewClinicIds: string[];
}

// Raw SQL for the same reason as consents.sql.ts: the database's clock says when a grant
// begins and ends, so every API server agrees to the millisecond. It is read at the start of
// each statement, so a grant that ends while a transaction is running ends for that
// transaction too. The scoped client does not see raw SQL, so the group filter is written
// out in each query.

/**
 * Makes requests about one clinician and one patient wait for each other until the
 * transaction ends. Without it, two requests at once could both find no open grant.
 */
export async function lockGrantsOf(
  tx: Db,
  clinicGroupId: string,
  accountId: string,
  patientId: string,
) {
  const key = ['break-glass', clinicGroupId, accountId, patientId].join('|');
  // The cast is there because Prisma cannot read a column of type void.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}::text, 0))::text`;
}

/** The clinician's grant for this patient that has not ended yet, if there is one. */
export async function findOpenGrant(
  db: Db,
  clinicGroupId: string,
  accountId: string,
  patientId: string,
): Promise<GrantRow | null> {
  const rows = await db.$queryRaw<GrantRow[]>`
    SELECT g.id,
           g.patient_id AS "patientId",
           g.reason_code AS "reasonCode",
           g.granted_at AS "grantedAt",
           g.expires_at AS "expiresAt"
    FROM break_glass_grants g
    WHERE g.clinic_group_id = ${clinicGroupId}::uuid
      AND g.account_id = ${accountId}::uuid
      AND g.patient_id = ${patientId}::uuid
      AND g.expires_at > ${PRESENT}
    ORDER BY g.expires_at DESC
    LIMIT 1`;
  return rows[0] ?? null;
}

/** Adds a grant that begins now and ends `minutes` later. */
export async function insertGrant(db: Db, grant: NewGrant): Promise<GrantRow> {
  const { clinicGroupId, accountId, patientId, reasonCode, reasonText, minutes } = grant;
  const rows = await db.$queryRaw<GrantRow[]>`
    INSERT INTO break_glass_grants
      (clinic_group_id, account_id, patient_id, reason_code, reason_text, review_clinic_ids,
       granted_at, expires_at)
    VALUES (
      ${clinicGroupId}::uuid,
      ${accountId}::uuid,
      ${patientId}::uuid,
      ${reasonCode},
      ${reasonText},
      ${grant.reviewClinicIds}::uuid[],
      date_trunc('milliseconds', ${PRESENT}),
      date_trunc('milliseconds', ${PRESENT}) + make_interval(mins => ${minutes}::int)
    )
    RETURNING id,
              patient_id AS "patientId",
              reason_code AS "reasonCode",
              granted_at AS "grantedAt",
              expires_at AS "expiresAt"`;
  return rows[0]!;
}
