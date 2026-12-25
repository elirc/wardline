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
  /**
   * A slot that came free is held out to someone on the waiting list until `expiresAt`. Ask
   * Scheduling whether the offer is still open before acting on it late.
   */
  'waitlist.offer-made': {
    offerId: string;
    entryId: string;
    patientId: string;
    clinicId: string;
    providerId: string;
    startsAt: string;
    endsAt: string;
    expiresAt: string;
  };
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

export type EventType = keyof EventPayloads;

export interface DomainEvent<T extends EventType = EventType> {
  id: string;
  type: T;
  clinicGroupId: string;
  occurredAt: string;
  payload: EventPayloads[T];
}
