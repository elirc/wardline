import type { Db } from '@wardline/db';
import type { DayNumbers } from './clinic-day';

/**
 * Makes two rebuilds of one clinic wait for each other until the transaction ends. The second
 * then reads what is true after the first, so an older picture never replaces a newer one.
 */
export async function lockClinicDays(tx: Db, clinicGroupId: string, clinicId: string) {
  const name = ['report_clinic_days', clinicGroupId, clinicId].join('|');
  // The cast is there because Prisma cannot read a column of type void.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${name}::text, 0))::text`;
}

/**
 * Writes the days of one clinic in one statement, and returns how many rows it added or
 * changed. A day whose numbers are already right is left alone, so a second run writes
 * nothing. The days travel as one JSON value, which needs no array of each type.
 */
export function saveClinicDays(
  tx: Db,
  clinicGroupId: string,
  clinicId: string,
  days: readonly DayNumbers[],
): Promise<number> {
  return tx.$executeRaw`
    INSERT INTO report_clinic_days AS kept (
      clinic_group_id, clinic_id, local_date, available_minutes, booked_minutes,
      appointment_count, open_count, completed_count, cancelled_count, no_show_count
    )
    SELECT ${clinicGroupId}::uuid, ${clinicId}::uuid, day."localDate",
           day."availableMinutes", day."bookedMinutes", day."appointmentCount",
           day."openCount", day."completedCount", day."cancelledCount", day."noShowCount"
    FROM jsonb_to_recordset(${JSON.stringify(days)}::jsonb) AS day(
      "localDate" date, "availableMinutes" integer, "bookedMinutes" integer,
      "appointmentCount" integer, "openCount" integer, "completedCount" integer,
      "cancelledCount" integer, "noShowCount" integer
    )
    ON CONFLICT (clinic_group_id, clinic_id, local_date) DO UPDATE SET
      available_minutes = EXCLUDED.available_minutes,
      booked_minutes = EXCLUDED.booked_minutes,
      appointment_count = EXCLUDED.appointment_count,
      open_count = EXCLUDED.open_count,
      completed_count = EXCLUDED.completed_count,
      cancelled_count = EXCLUDED.cancelled_count,
      no_show_count = EXCLUDED.no_show_count
    WHERE (kept.available_minutes, kept.booked_minutes, kept.appointment_count, kept.open_count,
           kept.completed_count, kept.cancelled_count, kept.no_show_count)
      IS DISTINCT FROM
          (EXCLUDED.available_minutes, EXCLUDED.booked_minutes, EXCLUDED.appointment_count,
           EXCLUDED.open_count, EXCLUDED.completed_count, EXCLUDED.cancelled_count,
           EXCLUDED.no_show_count)`;
}
