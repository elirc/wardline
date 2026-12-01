import { Prisma, type Db } from '@wardline/db';

/** The two parties of a thread. The care team is one side, whoever of them reads or writes. */
export type Side = 'patient' | 'care_team';

export interface Place {
  position: number;
  sentAt: Date;
}

/**
 * Takes the next place in a thread for a message from `side`, or returns null when the thread
 * is closed or is not in this group. One statement counts the message, reads its position and
 * holds the row until the caller's transaction ends. Two messages sent at once therefore get
 * two positions, and a message cannot slip into a thread that is being closed.
 *
 * Raw SQL, because the moment is the database's and the position has to come back from the
 * same statement. The scoped client does not see raw SQL, so the group is written out.
 */
export async function takeNextPlace(
  db: Db,
  clinicGroupId: string,
  threadId: string,
  side: Side,
): Promise<Place | null> {
  const counter = side === 'patient' ? Prisma.sql`from_patient` : Prisma.sql`from_care_team`;
  // Never earlier than the message before: a statement that waited for the row began before
  // the one it waited for ended.
  const rows = await db.$queryRaw<Place[]>`
    UPDATE message_threads
    SET ${counter} = ${counter} + 1,
        last_message_at = GREATEST(last_message_at, statement_timestamp())
    WHERE clinic_group_id = ${clinicGroupId}::uuid
      AND id = ${threadId}::uuid
      AND status = 'open'
    RETURNING from_patient + from_care_team AS "position", last_message_at AS "sentAt"`;
  return rows[0] ?? null;
}
