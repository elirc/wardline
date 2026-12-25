import type { Db } from '@wardline/db';

/**
 * Makes everything that bills one visit wait its turn until the transaction ends. The visit's
 * row belongs to Records, so the lock is on a name and not on the row.
 */
export async function lockVisitBilling(tx: Db, clinicGroupId: string, visitId: string) {
  const name = ['billing.visit', clinicGroupId, visitId].join('|');
  // The cast is there because Prisma cannot read a column of type void.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${name}::text, 0))::text`;
}
