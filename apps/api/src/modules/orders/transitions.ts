import type { OrderStatus } from '@wardline/contracts';

/** The diagram in docs/data-model.md. A test reads the diagram and fails if the two differ. */
export const NEXT_STATUSES: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  draft: ['signed', 'cancelled'],
  signed: ['sent'],
  sent: ['acknowledged', 'rejected'],
  acknowledged: ['completed', 'cancelled'],
  rejected: [],
  completed: [],
  cancelled: [],
};

export const canBecome = (from: OrderStatus, to: OrderStatus) => NEXT_STATUSES[from].includes(to);
