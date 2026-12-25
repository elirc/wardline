import type { Db, OrderStatus } from '@wardline/db';

export interface LockedOrder {
  id: string;
  status: OrderStatus;
  version: number;
}

/**
 * Takes the order's row lock until the transaction ends, so its status and version stay as
 * they are read here. Whoever rewrites, signs or cancels an order takes it first. Answers null
 * for an unknown order, or one in another clinic group.
 */
export async function lockOrder(
  tx: Db,
  clinicGroupId: string,
  orderId: string,
): Promise<LockedOrder | null> {
  const rows = await tx.$queryRaw<LockedOrder[]>`
    SELECT id, version, status::text AS status
    FROM orders
    WHERE clinic_group_id = ${clinicGroupId}::uuid AND id = ${orderId}::uuid
    FOR NO KEY UPDATE`;
  return rows[0] ?? null;
}
