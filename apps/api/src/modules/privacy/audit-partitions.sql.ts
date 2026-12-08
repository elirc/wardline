import type { PrismaClient } from '@wardline/db';

export interface PartitionCheck {
  /** Rows in the default partition. They belong to a month that had no partition. */
  strayRows: number;
  /** Months that could not get a partition, because such rows are in the way. */
  blockedMonths: number;
}

/**
 * Makes the partitions of this month and the next three where they are missing, and looks
 * into the default partition. The application's database role cannot create tables. It may
 * call this one function, which runs with its owner's rights and takes no arguments
 * (migration `20261207140000_audit_oversight`). No group filter: partitions hold every group.
 */
export async function ensureNextAuditPartitions(db: PrismaClient): Promise<PartitionCheck> {
  const rows = await db.$queryRaw<{ strayRows: bigint; blockedMonths: number }[]>`
    SELECT stray_rows AS "strayRows", blocked_months AS "blockedMonths"
    FROM ensure_next_audit_partitions()`;
  const [row] = rows;
  return { strayRows: Number(row?.strayRows ?? 0), blockedMonths: row?.blockedMonths ?? 0 };
}
