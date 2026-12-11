import type { Db } from '@wardline/db';

/**
 * Empties the body of at most `limit` partner deliveries that are old enough, and returns how
 * many. The rows stay: the repeat check needs the partner and the delivery ID for good.
 *
 * Raw SQL, because Prisma cannot say SKIP LOCKED. It never waits for a row that the worker is
 * processing, and a row it skips is still there the next night.
 */
export function emptyOldBodies(
  db: Db,
  { processedBefore, receivedBefore }: { processedBefore: Date; receivedBefore: Date },
  limit: number,
): Promise<number> {
  return db.$executeRaw`
    WITH batch AS (
      SELECT id FROM webhook_deliveries
      WHERE body IS NOT NULL
        AND (processed_at < ${processedBefore} OR received_at < ${receivedBefore})
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE webhook_deliveries d SET body = NULL FROM batch WHERE d.id = batch.id`;
}
