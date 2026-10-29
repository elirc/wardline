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

export interface SharedVisit {
  id: string;
  status: VisitStatus;
  patientId: string;
  clinicId: string;
  appointmentId: string;
}

/**
 * Takes a share lock on the visit until the transaction ends, and reads what another module
 * needs to attach a row to it. `FOR SHARE` lets several such readers hold the visit at once,
 * and still waits for a completion, which takes `FOR NO KEY UPDATE` on the same row. The order
 * of locks is appointment then visit; this takes only the visit, so it adds no cycle.
 */
export async function shareVisit(
  tx: Db,
  clinicGroupId: string,
  visitId: string,
): Promise<SharedVisit | null> {
  const rows = await tx.$queryRaw<SharedVisit[]>`
    SELECT id,
           status::text AS status,
           patient_id AS "patientId",
           clinic_id AS "clinicId",
           appointment_id AS "appointmentId"
    FROM visits
    WHERE clinic_group_id = ${clinicGroupId}::uuid AND id = ${visitId}::uuid
    FOR SHARE`;
  return rows[0] ?? null;
}
