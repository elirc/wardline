import { EventRegistry } from '../../src/platform/events';
import { WebhookBodyCleanUp } from '../../src/platform/webhooks.clean-up';
import { startApp, type TestApp } from '../app';

const DAY = 24 * 3_600_000;
const NOW = new Date('2026-12-11T03:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
const BODY = '{"reference":"LAB-1","name":"Jane Example"}';

describe('the nightly clean-up of partner deliveries', () => {
  let t: TestApp;
  let cleanUp: WebhookBodyCleanUp;
  let deliveries = 0;

  beforeAll(async () => {
    t = await startApp();
    cleanUp = t.app.get(WebhookBodyCleanUp);
  });
  afterAll(() => t.stop());
  beforeEach(() => t.reset());

  interface Age {
    received: number;
    processed?: number;
    outcome?: 'processed' | 'ignored';
    failed?: number;
  }
  const delivery = async ({ received, processed, outcome = 'processed', failed }: Age) => {
    const group = processed === undefined ? null : (await t.make.group()).id;
    return t.prisma.webhookDelivery.create({
      data: {
        partner: 'lab',
        deliveryId: `delivery-${(deliveries += 1)}`,
        body: BODY,
        receivedAt: daysAgo(received),
        ...(processed !== undefined && {
          processedAt: daysAgo(processed),
          outcome,
          clinicGroupId: outcome === 'processed' ? group : null,
        }),
        ...(failed !== undefined && { failedAt: daysAgo(failed), attempts: 8 }),
      },
    });
  };
  const bodyOf = async ({ id }: { id: string }) =>
    (await t.prisma.webhookDelivery.findUniqueOrThrow({ where: { id } })).body;

  it('empties a body 30 days after the delivery was processed, in every group', async () => {
    const old = [
      await delivery({ received: 31, processed: 30.1 }),
      await delivery({ received: 45, processed: 44 }),
      await delivery({ received: 40, processed: 40, outcome: 'ignored' }),
    ];
    const recent = [
      await delivery({ received: 30, processed: 29.9 }),
      await delivery({ received: 2, processed: 2 }),
      // It waited a long time for our own row, and was processed only last week.
      await delivery({ received: 60, processed: 7 }),
    ];

    expect(await cleanUp.run(NOW)).toBe(3);

    for (const row of old) expect(await bodyOf(row)).toBeNull();
    for (const row of recent) expect(await bodyOf(row)).toBe(BODY);
  });

  it('empties a body 90 days after it arrived, processed or not', async () => {
    const old = [
      await delivery({ received: 90.1 }),
      await delivery({ received: 120, failed: 119 }),
      await delivery({ received: 100, processed: 5 }),
    ];
    const recent = [
      await delivery({ received: 89.9 }),
      await delivery({ received: 50, failed: 50 }),
    ];

    expect(await cleanUp.run(NOW)).toBe(3);

    for (const row of old) expect(await bodyOf(row)).toBeNull();
    for (const row of recent) expect(await bodyOf(row)).toBe(BODY);
  });

  it('keeps the row and everything else on it, so a repeat is still recognised', async () => {
    const before = await delivery({ received: 45, processed: 44 });

    await cleanUp.run(NOW);

    const after = await t.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: before.id } });
    expect(after).toEqual({ ...before, body: null });
    const repeat = t.prisma.webhookDelivery.create({
      data: { partner: 'lab', deliveryId: before.deliveryId, body: BODY },
    });
    await expect(repeat).rejects.toMatchObject({ code: 'P2002' });
  });

  it('works through more rows than one batch holds, and finds nothing the second time', async () => {
    for (let n = 0; n < 7; n += 1) await delivery({ received: 45, processed: 44 });
    const kept = await delivery({ received: 1, processed: 1 });

    expect(await cleanUp.run(NOW, 3)).toBe(7);
    expect(await cleanUp.run(NOW, 3)).toBe(0);
    expect(await t.prisma.webhookDelivery.count({ where: { body: null } })).toBe(7);
    expect(await bodyOf(kept)).toBe(BODY);
  });

  it('does not wait for a row that the worker holds, and takes it the next night', async () => {
    const held = await delivery({ received: 45, processed: 44 });
    const free = await delivery({ received: 45, processed: 44 });

    await t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM webhook_deliveries WHERE id = ${held.id}::uuid FOR UPDATE`;
      expect(await cleanUp.run(NOW)).toBe(1);
    });
    expect(await bodyOf(held)).toBe(BODY);
    expect(await bodyOf(free)).toBeNull();

    expect(await cleanUp.run(new Date(NOW.getTime() + DAY))).toBe(1);
    expect(await bodyOf(held)).toBeNull();
  });

  it('is run by the worker once a day', () => {
    const job = t.app.get(EventRegistry).scan().scheduled.get('webhook-inbox.clean-up');
    expect(job?.everyMs).toBe(DAY);
  });
});
