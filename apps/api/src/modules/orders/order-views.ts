import type { Order } from '@wardline/contracts';
import type { Prisma } from '@wardline/db';

/** What is loaded beside an order to show it: its lines, in the order they were typed. */
export const ORDER_PARTS = {
  prescriptionItems: { orderBy: { position: 'asc' } },
  labItems: { orderBy: { position: 'asc' } },
} satisfies Prisma.OrderInclude;

export type OrderRow = Prisma.OrderGetPayload<{ include: typeof ORDER_PARTS }>;

/** Fields are named one by one, so a new column is not shown by accident. */
export function toOrder(row: OrderRow): Order {
  const facts = {
    id: row.id,
    visitId: row.visitId,
    patientId: row.patientId,
    clinicId: row.clinicId,
    status: row.status,
    orderedBy: row.orderedByAccountId,
    signedBy: row.signedByAccountId,
    signedAt: row.signedAt?.toISOString() ?? null,
    cancelledBy: row.cancelledByAccountId,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    cancelledReason: row.cancelledReason,
    partnerRef: row.partnerRef,
    createdAt: row.createdAt.toISOString(),
    version: row.version,
  };
  if (row.kind === 'prescription') {
    const items = row.prescriptionItems.map(({ medication, directions, quantity, refills }) => ({
      medication,
      directions,
      quantity,
      refills,
    }));
    return { ...facts, kind: 'prescription', items };
  }
  return { ...facts, kind: 'lab', items: row.labItems.map(({ test, note }) => ({ test, note })) };
}
