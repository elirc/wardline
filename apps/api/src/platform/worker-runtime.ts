import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { DomainEvent } from '@wardline/events';
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import { Database } from './database';
import { ENV, type Env } from './env';
import { EventDelivery } from './event-delivery';
import { EventRegistry } from './events';
import { claimWaitingEvents } from './outbox.sql';

const POLL_MS = 500;
const BATCH = 100;

/** Relays events from the outbox to one queue per consumer, and runs them. Worker only. */
@Injectable()
export class WorkerRuntime implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WorkerRuntime.name);
  private readonly connection: ConnectionOptions;
  private readonly queues = new Map<string, Queue>();
  private readonly workers: Worker[] = [];
  private timer?: NodeJS.Timeout;
  private relaying: Promise<void> = Promise.resolve();
  private stopping = false;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly db: Database,
    private readonly registry: EventRegistry,
    private readonly delivery: EventDelivery,
  ) {
    this.connection = { url: env.REDIS_URL, maxRetriesPerRequest: null };
  }

  async onApplicationBootstrap() {
    const { consumers, scheduled } = this.registry.scan();
    for (const consumer of consumers.keys()) {
      this.open(consumer, async (job) => {
        await this.delivery.deliver(consumer, job.data as DomainEvent);
      });
    }
    for (const [name, { everyMs, run }] of scheduled) {
      const queue = this.open(`scheduled.${name}`, run);
      // BullMQ queues the next run when this one starts. The limit covers every worker process.
      await queue.setGlobalConcurrency(1);
      // The next run is the retry.
      await queue.upsertJobScheduler(name, { every: everyMs }, { name, opts: { attempts: 1 } });
    }
    this.relaying = this.relayLoop();
    this.logger.log(`worker ready: ${consumers.size} consumers, ${scheduled.size} scheduled jobs`);
  }

  async onApplicationShutdown() {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.relaying;
    await Promise.all(this.workers.map((worker) => worker.close()));
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
  }

  /**
   * Moves one batch and returns its size. The rows stay locked while Redis receives them. If
   * the process dies between the two, they are sent again, and consumers recognise the repeat.
   */
  relayOnce(): Promise<number> {
    return this.db.unscoped.$transaction(async (tx) => {
      const events = await claimWaitingEvents(tx, BATCH);
      if (events.length === 0) return 0;
      for (const [consumer, handlers] of this.registry.consumers) {
        const jobs = events
          .filter((event) => handlers.has(event.type))
          .map((event) => ({ name: event.type, data: event, opts: { jobId: event.id } }));
        if (jobs.length > 0) await this.queues.get(consumer)?.addBulk(jobs);
      }
      await tx.outboxEvent.updateMany({
        where: { id: { in: events.map((event) => event.id) } },
        data: { publishedAt: new Date() },
      });
      return events.length;
    });
  }

  private async relayLoop(): Promise<void> {
    const moved = await this.relayOnce().catch((error: unknown) => {
      this.logger.error({ err: error, msg: 'outbox relay failed' });
      return 0;
    });
    if (this.stopping) return;
    // A full batch means there is probably more waiting.
    const wait = moved === BATCH ? 0 : POLL_MS;
    this.timer = setTimeout(() => {
      this.relaying = this.relayLoop();
    }, wait);
  }

  private open(name: string, run: (job: Job) => Promise<void>): Queue {
    const shared = { connection: this.connection, prefix: this.env.QUEUE_PREFIX };
    const queue = new Queue(name, {
      ...shared,
      defaultJobOptions: {
        attempts: 8,
        backoff: { type: 'exponential', delay: 1_000 },
        removeOnComplete: { age: 24 * 3600, count: 5_000 },
      },
    });
    const worker = new Worker(name, run, { ...shared, concurrency: 5 });
    // Job data can be read in Redis by its ID, so it stays out of the log.
    worker.on('failed', (job, error) =>
      this.logger.error({
        msg: 'job failed',
        queue: name,
        job: job?.id,
        attempt: job?.attemptsMade,
        err: error,
      }),
    );
    worker.on('error', (error) =>
      this.logger.error({ msg: 'queue error', queue: name, err: error }),
    );
    this.queues.set(name, queue);
    this.workers.push(worker);
    return queue;
  }
}
