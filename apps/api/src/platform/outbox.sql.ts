import type { Db } from '@wardline/db';
import type { EventPayloads, EventType } from '@wardline/events';

export interface WaitingEvent {
  id: string;
  type: EventType;
  clinicGroupId: string;
  occurredAt: Date;
  payload: EventPayloads[EventType];
}

/**
 * Claims the oldest unpublished events of every group. SKIP LOCKED lets several workers relay
 * at once without sending the same event twice.
 */
export function claimWaitingEvents(tx: Db, limit: number): Promise<WaitingEvent[]> {
  return tx.$queryRaw<WaitingEvent[]>`
    SELECT id, type, payload,
           clinic_group_id AS "clinicGroupId",
           occurred_at AS "occurredAt"
    FROM outbox_events
    WHERE published_at IS NULL
    ORDER BY occurred_at, id
    LIMIT ${limit}
    FOR UPDATE SKIP LOCKED`;
}
