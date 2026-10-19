import type { AppointmentStatus } from '@wardline/contracts';

/** The diagram in docs/data-model.md. A test reads the diagram and fails if the two differ. */
export const NEXT_STATUSES: Readonly<Record<AppointmentStatus, readonly AppointmentStatus[]>> = {
  booked: ['confirmed', 'checked_in', 'cancelled', 'no_show'],
  confirmed: ['checked_in', 'cancelled', 'no_show'],
  checked_in: ['completed'],
  completed: [],
  cancelled: [],
  no_show: [],
};

export const canBecome = (from: AppointmentStatus, to: AppointmentStatus) =>
  NEXT_STATUSES[from].includes(to);

/** An appointment that is still to happen, and so can be moved or cancelled. */
export const isUpcoming = (status: AppointmentStatus) => canBecome(status, 'cancelled');
