import { Injectable, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Db } from '@wardline/db';
import type { DomainEvent } from '@wardline/events';
import { factories, openTestDatabase, type TestDatabase } from '@wardline/testing';
import { systemContext, type TenantContext } from '../../src/platform/context';
import { Database } from '../../src/platform/database';
import { EventDelivery } from '../../src/platform/event-delivery';
import { EventConsumer, OnEvent, Outbox, Scheduled } from '../../src/platform/events';
import { PlatformModule } from '../../src/platform/platform.module';
import { WorkerRuntime } from '../../src/platform/worker-runtime';

const seen: string[] = [];
let failuresLeft = 0;

@EventConsumer('probe')
class ProbeConsumer {
  @OnEvent('account.locked')
  async locked(ctx: TenantContext, tx: Db, event: DomainEvent<'account.locked'>) {
    await tx.featureFlag.create({
      data: { clinicGroupId: ctx.clinicGroupId, key: event.payload.accountId },
    });
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      throw new Error('try again');
    }
    seen.push(event.payload.accountId);
  }
}

const runs = { finished: 0, active: 0, mostAtOnce: 0 };

@Injectable()
class SlowJob {
  @Scheduled('probe-slow', 200)
  async run() {
    runs.active += 1;
    runs.mostAtOnce = Math.max(runs.mostAtOnce, runs.active);
    await new Promise((resolve) => setTimeout(resolve, 700));
    runs.active -= 1;
    runs.finished += 1;
  }
}

@Module({ imports: [PlatformModule], providers: [ProbeConsumer, SlowJob, WorkerRuntime] })
class ProbeWorkerModule {}

async function until(done: () => boolean | Promise<boolean>, ms = 15_000) {
  const deadline = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the worker');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe('events', () => {
  let database: TestDatabase;
  let worker: TestingModule;
  let ctx: TenantContext;
  const publish = (accountId: string) => {
    const outbox = worker.get(Outbox);
    return worker
      .get(Database)
      .transaction(ctx, (tx) => outbox.publish(ctx, tx, 'account.locked', { accountId }));
  };

  beforeAll(async () => {
    database = await openTestDatabase();
    worker = await Test.createTestingModule({ imports: [ProbeWorkerModule] }).compile();
    await worker.init();
  });
  beforeEach(async () => {
    await database.reset();
    seen.length = 0;
    ctx = systemContext((await factories(database.prisma).group()).id, 'test');
  });
  afterAll(async () => {
    await worker.close();
    await database.close();
  });

  it('delivers an event after its transaction commits', async () => {
    await publish('one');
    await until(() => seen.length === 1);
    expect(seen).toEqual(['one']);
  });

  it('forgets an event whose transaction rolled back', async () => {
    const work = worker.get(Database).transaction(ctx, async (tx) => {
      await worker.get(Outbox).publish(ctx, tx, 'account.locked', { accountId: 'never' });
      throw new Error('changed my mind');
    });
    await expect(work).rejects.toThrow('changed my mind');
    expect(await database.prisma.outboxEvent.count()).toBe(0);
  });

  it('undoes the work of a failed attempt and tries again', async () => {
    failuresLeft = 1;
    await publish('retried');
    // The handler runs before its transaction commits, so wait for the row and not for `seen`.
    await until(async () => (await database.prisma.featureFlag.count()) === 1);
    expect(seen).toEqual(['retried']);
  });

  it('never runs a scheduled job twice at once, even when it is slower than its interval', async () => {
    await until(() => runs.finished >= 3, 30_000);
    expect(runs.mostAtOnce).toBe(1);
  });

  it('handles an event once, even when two deliveries overlap', async () => {
    const event: DomainEvent<'account.locked'> = {
      id: '0197a5b0-0000-7000-8000-000000000001',
      type: 'account.locked',
      clinicGroupId: ctx.clinicGroupId,
      occurredAt: new Date().toISOString(),
      payload: { accountId: 'twice' },
    };
    const delivery = worker.get(EventDelivery);
    const results = await Promise.all([
      delivery.deliver('probe', event),
      delivery.deliver('probe', event),
    ]);
    expect(results.sort()).toEqual([false, true]);
    expect(seen).toEqual(['twice']);
  });
});
