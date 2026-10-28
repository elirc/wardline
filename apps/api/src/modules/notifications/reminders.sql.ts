import { Prisma, type Db, type MessageChannel } from '@wardline/db';

export interface DueReminder {
  id: string;
  clinicGroupId: string;
  appointmentId: string;
  channel: MessageChannel;
  sendAt: Date;
}

export interface ClaimedReminder {
  id: string;
  attempts: number;
}

/** A failed attempt is tried again after this long. */
export const RETRY_MS = 5 * 60_000;

// Has to stay the same condition as the index reminders_due_idx, or the index is not used.
const WAITING = Prisma.sql`status = 'pending'`;

const due = (now: Date) => Prisma.sql`
  ${WAITING} AND send_at <= ${now}::timestamptz
  AND (last_attempt_at IS NULL OR last_attempt_at <= ${new Date(now.getTime() - RETRY_MS)}::timestamptz)`;

/**
 * The reminders of every group that are due, oldest first, after the last one of the page
 * before. It locks nothing: a row is claimed by itself, when its turn comes.
 */
export function dueReminders(
  db: Db,
  now: Date,
  limit: number,
  after?: Pick<DueReminder, 'sendAt' | 'id'>,
): Promise<DueReminder[]> {
  const later = after
    ? Prisma.sql`AND (send_at, id) > (${after.sendAt}::timestamptz, ${after.id}::uuid)`
    : Prisma.empty;
  return db.$queryRaw<DueReminder[]>`
    SELECT id, channel::text AS channel,
           clinic_group_id AS "clinicGroupId",
           appointment_id AS "appointmentId",
           send_at AS "sendAt"
    FROM reminders
    WHERE ${due(now)} ${later}
    ORDER BY send_at, id
    LIMIT ${limit}`;
}

/**
 * Locks one reminder until the transaction ends, if it is still due. SKIP LOCKED answers
 * nothing for a row that another worker holds, so two workers never send the same one.
 */
export async function claimReminder(
  tx: Db,
  clinicGroupId: string,
  id: string,
  now: Date,
): Promise<ClaimedReminder | null> {
  const rows = await tx.$queryRaw<ClaimedReminder[]>`
    SELECT id, attempts
    FROM reminders
    WHERE clinic_group_id = ${clinicGroupId}::uuid AND id = ${id}::uuid AND ${due(now)}
    FOR UPDATE SKIP LOCKED`;
  return rows[0] ?? null;
}
