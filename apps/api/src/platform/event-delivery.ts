import { Injectable } from '@nestjs/common';
import type { DomainEvent } from '@wardline/events';
import { systemContext } from './context';
import { Database } from './database';
import { EventRegistry } from './events';

/** Hands one event to one consumer, at most once per event however often it is delivered. */
@Injectable()
export class EventDelivery {
  constructor(
    private readonly db: Database,
    private readonly registry: EventRegistry,
  ) {}

  /** Returns false when the consumer had already handled the event, or does not want it. */
  async deliver(consumer: string, event: DomainEvent): Promise<boolean> {
    const handler = this.registry.scan().consumers.get(consumer)?.get(event.type);
    if (!handler) return false;
    const ctx = systemContext(event.clinicGroupId, consumer);
    return this.db.transaction(ctx, async (tx) => {
      // A second delivery waits here until the first commits, and then inserts nothing.
      const { count } = await tx.processedEvent.createMany({
        data: [{ consumer, eventId: event.id }],
        skipDuplicates: true,
      });
      if (count === 0) return false;
      await handler(ctx, tx, event);
      return true;
    });
  }
}
