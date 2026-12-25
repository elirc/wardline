/**
 * Every domain event and what it carries. Events hold IDs and facts, never patient details.
 * Changing one needs the publisher's and the consumers' owners on the pull request.
 */
export interface EventPayloads {
  'account.locked': { accountId: string };
  /** A sign-in is waiting for its second step. The code is made when this is handled. */
  'account.mfa-code-requested': { accountId: string; sessionId: string };
  /**
   * Someone asked for a link to choose a password, or was invited. The link is made when this
   * is handled.
   */
  'account.password-reset-requested': { accountId: string; invitation?: boolean };
  'staff.assignment-changed': { staffMemberId: string; clinicId: string };
  'patient.registered': { patientId: string; clinicId: string };
  'appointment.booked': AppointmentEvent;
  /**
   * One event for a move, and no cancelled or booked event beside it. `appointmentId` is the
   * new appointment. `previous` is the one it replaced, which is now cancelled.
   */
  'appointment.rescheduled': AppointmentEvent & { previous: AppointmentPlace };
  'appointment.cancelled': AppointmentEvent;
  'appointment.no-show': AppointmentEvent;
  'visit.completed': VisitCompleted;
  'order.signed': OrderSigned;
}

/** Where and when an appointment is. Moments are ISO strings in UTC. */
export type AppointmentPlace = {
  appointmentId: string;
  providerId: string;
  startsAt: string;
  endsAt: string;
};

/**
 * What every appointment event carries. The status is not here: an event can arrive late or
 * twice, so a consumer that needs the status asks Scheduling for it.
 */
export type AppointmentEvent = AppointmentPlace & { patientId: string; clinicId: string };

/** One service of a visit. The code is as the physician sent it, in upper case. */
export type ServiceCodeLine = { code: string; quantity: number };

/**
 * A physician closed a visit, and its appointment is completed. `serviceCodes` has each code
 * once and may be empty. Records does not know the price list, so a consumer has to expect a
 * code that it does not know. A visit can be completed days after the patient was seen:
 * `openedAt` is when the visit took place.
 */
export type VisitCompleted = {
  visitId: string;
  appointmentId: string;
  clinicId: string;
  patientId: string;
  providerId: string;
  serviceCodes: ServiceCodeLine[];
  openedAt: string;
  completedAt: string;
};

/**
 * A physician signed an order, which is now ready to go to the pharmacy or the lab. An event
 * can arrive late or twice, and an order can be cancelled, so a consumer asks Orders what the
 * order says and whether it still stands.
 */
export type OrderSigned = {
  orderId: string;
  visitId: string;
  clinicId: string;
  patientId: string;
  kind: 'prescription' | 'lab';
};

export type EventType = keyof EventPayloads;

export interface DomainEvent<T extends EventType = EventType> {
  id: string;
  type: T;
  clinicGroupId: string;
  occurredAt: string;
  payload: EventPayloads[T];
}
