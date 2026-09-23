import { applyDecorators, Injectable, SetMetadata } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import type { Db } from '@wardline/db';
import type { DomainEvent, EventPayloads, EventType } from '@wardline/events';
import type { TenantContext } from './context';

@Injectable()
export class Outbox {
  /** Call inside the transaction that makes the change. The event exists only if it commits. */
  async publish<T extends EventType>(
    ctx: Pick<TenantContext, 'clinicGroupId'>,
    tx: Db,
    type: T,
    payload: EventPayloads[T],
  ): Promise<void> {
    await tx.outboxEvent.create({ data: { type, clinicGroupId: ctx.clinicGroupId, payload } });
  }
}

const CONSUMER = 'wardline:consumer';
const HANDLES = 'wardline:handles';
const SCHEDULED = 'wardline:scheduled';

/** A class that reacts to events. Each consumer has its own queue, retries and backlog. */
export const EventConsumer = (name: string) =>
  applyDecorators(Injectable(), SetMetadata(CONSUMER, name));

/**
 * Handles events of these types. The method runs in a transaction that also marks the event
 * as processed, so a repeated delivery does nothing. Do all database work through `tx`.
 */
export const OnEvent = (...types: EventType[]) => SetMetadata(HANDLES, types);

/**
 * Runs a method at an interval, on one worker at a time. A run that takes longer than the
 * interval delays the next one and never overlaps it. A failed run waits for the next. If the
 * worker dies halfway, the run is started again, so every job must be safe to repeat.
 */
export const Scheduled = (name: string, everyMs: number) =>
  SetMetadata(SCHEDULED, { name, everyMs });

export type EventHandler<T extends EventType = EventType> = (
  ctx: TenantContext,
  tx: Db,
  event: DomainEvent<T>,
) => Promise<void>;

interface ScheduledJob {
  everyMs: number;
  run: () => Promise<void>;
}

/** Finds every consumer and scheduled job among the application's providers. */
@Injectable()
export class EventRegistry {
  readonly consumers = new Map<string, Map<EventType, EventHandler>>();
  readonly scheduled = new Map<string, ScheduledJob>();
  private scanned = false;

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
  ) {}

  scan(): this {
    if (this.scanned) return this;
    this.scanned = true;
    for (const { instance, metatype } of this.discovery.getProviders()) {
      if (!instance || typeof instance !== 'object' || !metatype) continue;
      const consumer = Reflect.getMetadata(CONSUMER, metatype) as string | undefined;
      const prototype = Object.getPrototypeOf(instance);
      for (const name of this.scanner.getAllMethodNames(prototype)) {
        const method = prototype[name] as (...args: unknown[]) => Promise<void>;
        this.addHandler(consumer, `${metatype.name}.${name}`, instance, method);
        this.addJob(instance, method);
      }
    }
    return this;
  }

  private addHandler(
    consumer: string | undefined,
    label: string,
    instance: object,
    method: (...args: unknown[]) => Promise<void>,
  ) {
    const types = Reflect.getMetadata(HANDLES, method) as EventType[] | undefined;
    if (!types) return;
    if (!consumer) throw new Error(`${label} needs @EventConsumer on its class`);
    const handlers = this.consumers.get(consumer) ?? new Map<EventType, EventHandler>();
    for (const type of types) {
      if (handlers.has(type)) throw new Error(`${consumer} handles ${type} twice`);
      handlers.set(type, (...args) => method.apply(instance, args));
    }
    this.consumers.set(consumer, handlers);
  }

  private addJob(instance: object, method: (...args: unknown[]) => Promise<void>) {
    const job = Reflect.getMetadata(SCHEDULED, method) as
      { name: string; everyMs: number } | undefined;
    if (!job) return;
    if (this.scheduled.has(job.name)) throw new Error(`Two jobs are named ${job.name}`);
    this.scheduled.set(job.name, { everyMs: job.everyMs, run: () => method.call(instance) });
  }
}
