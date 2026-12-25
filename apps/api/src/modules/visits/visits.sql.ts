import type { Db, VisitStatus } from '@wardline/db';

export interface LockedVisit {
  id: string;
  status: VisitStatus;
  version: number;
}

/**
 * Takes the visit's row lock until the transaction ends, so its status and version stay as
 * they are read here. Whoever takes it holds the lock of the visit's appointment already,
 * through Scheduling's `hold`: always the appointment first, then the visit.
 */
export async function lockVisit(
  tx: Db,
  clinicGroupId: string,
  visitId: string,
): Promise<LockedVisit | null> {
  const rows = await tx.$queryRaw<LockedVisit[]>`
    SELECT id, version, status::text AS status
    FROM visits
    WHERE clinic_group_id = ${clinicGroupId}::uuid AND id = ${visitId}::uuid
    FOR NO KEY UPDATE`;
  return rows[0] ?? null;
}
