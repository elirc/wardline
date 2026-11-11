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
  /**
   * Billing staff submitted a claim, which now waits to be sent to the clearinghouse. The
   * status is not here: whoever sends it reads the claim, and sends it only while it is
   * `submitted` and has no reference from the partner yet.
   */
  'claim.ready': { claimId: string; visitId: string; clinicId: string; patientId: string };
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
 * code that it does not know.
 *
 * Three moments, and they can be days apart: `appointmentStartsAt` is the date of service and
 * is what a claim is dated by, so that it reaches the policy in force on that day. `openedAt`
 * is when the clinician opened the visit, and `completedAt` when they closed it; a visit seen
 * on Friday may be written up on Monday. Do not date a claim by either of those.
 */
export type VisitCompleted = {
  visitId: string;
  appointmentId: string;
  clinicId: string;
  patientId: string;
  providerId: string;
  serviceCodes: ServiceCodeLine[];
  appointmentStartsAt: string;
  openedAt: string;
  completedAt: string;
};

export type EventType = keyof EventPayloads;

export interface DomainEvent<T extends EventType = EventType> {
  id: string;
  type: T;
  clinicGroupId: string;
  occurredAt: string;
  payload: EventPayloads[T];
}
