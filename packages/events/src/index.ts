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
}

export type EventType = keyof EventPayloads;

export interface DomainEvent<T extends EventType = EventType> {
  id: string;
  type: T;
  clinicGroupId: string;
  occurredAt: string;
  payload: EventPayloads[T];
}
