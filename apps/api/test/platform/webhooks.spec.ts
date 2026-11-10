import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import type { Db } from '@wardline/db';
// The partner's side of the contract. Signing with its code keeps the two from drifting apart.
import { sign, webhook, WebhookSender, type Webhook } from '../../../mock-partners/src/webhooks';
import { WebhookProcessor, type PartnerMessage } from '../../src/platform/webhooks';
import { startApp, type TenantContext, type TestApp } from '../app';

const SECRET = 'test-webhook-secret';
const PREVIOUS = 'test-webhook-secret-before';
const MINUTE = 60_000;

let failuresLeft = 0;
const handled: PartnerMessage[] = [];

/** Stands in for a domain. The payload names the group, and the work is one row in it. */
@WebhookProcessor('lab')
class ProbeProcessor implements WebhookProcessor {
  async groupOf({ payload }: PartnerMessage) {
    return (payload as { group?: string }).group ?? null;
  }

  async process(ctx: TenantContext, tx: Db, message: PartnerMessage) {
    await tx.featureFlag.create({
      data: { clinicGroupId: ctx.clinicGroupId, key: message.deliveryId },
    });
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      throw new Error(
        `could not file the result for ${(message.payload as { name?: string }).name}`,
      );
    }
    handled.push(message);
  }
}

interface Changes {
  partner?: string;
  secret?: string;
  /** Seconds, as the partner sends it. */
  timestamp?: number;
  /** Sent in place of what was signed. */
  sent?: { timestamp?: number; deliveryId?: string; body?: string; type?: string };
}

describe('partner webhooks', () => {
  let t: TestApp;
  let base = '';
  let group = '';
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  const post = (
    hook: Webhook,
    { partner, secret = SECRET, timestamp, sent = {} }: Changes = {},
  ) => {
    const signedAt = timestamp ?? nowSeconds();
    return t
      .http()
      .post(`/api/v1/webhooks/${partner ?? hook.partner}`)
      .set('content-type', sent.type ?? 'application/json')
      .set('x-delivery-id', sent.deliveryId ?? hook.deliveryId)
      .set('x-timestamp', String(sent.timestamp ?? signedAt))
      .set('x-signature', sign(secret, signedAt, hook))
      .send(sent.body ?? hook.body);
  };
  const stored = () => t.prisma.webhookDelivery.findMany({ orderBy: { receivedAt: 'asc' } });
  const result = (payload: object = {}) => webhook('lab', { group, ...payload });

  beforeAll(async () => {
    t = await startApp({ providers: [ProbeProcessor] });
    await t.app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(t.app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    handled.length = 0;
    failuresLeft = 0;
    group = (await t.make.group()).id;
  });

  describe('receiving', () => {
    it('stores what the partner sends, exactly, and leaves the work for later', async () => {
      const hook = webhook('lab', { group, note: 'spaces  and "quotes" stay as sent' });
      const sender = new WebhookSender({
        url: `${base}/api/v1/webhooks`,
        secret: SECRET,
        behaviour: { maxDelayMs: 0, repeatRate: 0, failureRate: 0 },
      });
      await expect(sender.deliver(hook)).resolves.toBe(true);
      expect(await stored()).toMatchObject([
        { partner: 'lab', deliveryId: hook.deliveryId, body: hook.body, processedAt: null },
      ]);
      expect(handled).toEqual([]);
    });

    it('answers 202 with nothing in the body', async () => {
      const response = await post(result());
      expect(response.status).toBe(202);
      expect(response.text).toBe('');
    });

    it.each<[string, Changes]>([
      ['is signed with another secret', { secret: 'somebody-elses-secret' }],
      ['has a changed body', { sent: { body: '{"group":"another"}' } }],
      ['has a changed delivery ID', { sent: { deliveryId: 'a-new-delivery' } }],
      [
        'has a changed time',
        { timestamp: nowSeconds() - 10 * 60, sent: { timestamp: nowSeconds() } },
      ],
    ])('refuses a webhook that %s', async (_what, changes) => {
      const response = await post(result(), changes);
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('webhook-signature-invalid');
      expect(await stored()).toEqual([]);
    });

    it('refuses a webhook without the signed headers', async () => {
      const response = await t
        .http()
        .post('/api/v1/webhooks/lab')
        .set('content-type', 'application/json')
        .send(result().body);
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('webhook-signature-invalid');
      expect(await stored()).toEqual([]);
    });

    it.each([
      ['older than five minutes', -(5 * 60 + 30)],
      ['from more than five minutes ahead', 5 * 60 + 30],
    ])('refuses a correctly signed webhook that is %s', async (_what, offset) => {
      const response = await post(result(), { timestamp: nowSeconds() + offset });
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('webhook-timestamp-out-of-range');
      expect(await stored()).toEqual([]);
    });

    it('accepts a webhook that took four minutes to arrive', async () => {
      const response = await post(result(), { timestamp: nowSeconds() - 4 * 60 });
      expect(response.status).toBe(202);
    });

    it('accepts the previous secret while the key is being rotated', async () => {
      expect((await post(result(), { secret: PREVIOUS })).status).toBe(202);
      expect(await stored()).toHaveLength(1);
    });

    it('refuses a body that is not valid JSON, even when it is signed', async () => {
      const hook: Webhook = { ...result(), body: '{"group": ' };
      const response = await post(hook);
      expect(response.status).toBe(400);
      expect(await stored()).toEqual([]);
    });

    it('refuses a body that is not sent as JSON', async () => {
      const response = await post(result(), { sent: { type: 'text/plain' } });
      expect(response.status).toBe(415);
      expect(await stored()).toEqual([]);
    });

    it('does not know a partner that is not on the list, even when it is signed', async () => {
      const response = await post(webhook('florist', { group }));
      expect(response.status).toBe(404);
      expect(await stored()).toEqual([]);
    });

    it('never repeats what was sent in a refusal', async () => {
      const hook = webhook('lab', { group, name: 'Jane Example' });
      const response = await post(hook, { secret: 'somebody-elses-secret' });
      expect(response.text).not.toContain('Jane');
      expect(response.text).not.toContain(hook.deliveryId);
    });
  });

  describe('repeats', () => {
    it('stores and processes a repeated delivery once', async () => {
      const hook = result();
      expect((await post(hook)).status).toBe(202);
      expect((await post(hook)).status).toBe(202);
      expect(await stored()).toHaveLength(1);

      await t.flushWebhooks();
      // Partners also repeat a delivery long after the first one was dealt with.
      expect((await post(hook)).status).toBe(202);
      await t.flushWebhooks();

      expect(await stored()).toHaveLength(1);
      expect(handled.map((message) => message.deliveryId)).toEqual([hook.deliveryId]);
    });

    it('stores one of several copies that arrive at the same moment', async () => {
      const hook = result();
      const responses = await Promise.all(Array.from({ length: 6 }, () => post(hook)));
      expect(responses.map((response) => response.status)).toEqual(Array(6).fill(202));
      expect(await stored()).toHaveLength(1);
    });

    it('keeps two partners apart when they use the same delivery ID', async () => {
      const hook = result();
      await post(hook);
      await post({ ...hook, partner: 'pharmacy' });
      expect((await stored()).map((row) => row.partner).sort()).toEqual(['lab', 'pharmacy']);
    });

    it('processes a delivery once when two workers pick it up together', async () => {
      await post(result());
      await Promise.all([t.flushWebhooks(), t.flushWebhooks(), t.flushWebhooks()]);
      expect(handled).toHaveLength(1);
      expect(await t.prisma.featureFlag.count()).toBe(1);
    });
  });

  describe('processing', () => {
    it('gives the processor the parsed message, inside the group it is about', async () => {
      const other = await t.make.group();
      const ours = result({ status: 'completed' });
      const theirs = webhook('lab', { group: other.id });
      await post(ours);
      await post(theirs);
      expect(await t.flushWebhooks()).toBe(2);

      const [row] = await stored();
      expect(handled[0]).toEqual({
        id: row?.id,
        partner: 'lab',
        deliveryId: ours.deliveryId,
        receivedAt: row?.receivedAt,
        payload: { group, status: 'completed' },
      });
      const flags = await t.prisma.featureFlag.findMany({ orderBy: { key: 'asc' } });
      expect(flags.map(({ clinicGroupId, key }) => ({ clinicGroupId, key }))).toEqual(
        [
          { clinicGroupId: group, key: ours.deliveryId },
          { clinicGroupId: other.id, key: theirs.deliveryId },
        ].sort((a, b) => a.key.localeCompare(b.key)),
      );
      expect((await stored()).every((delivery) => delivery.processedAt)).toBe(true);
      expect(await t.flushWebhooks()).toBe(0);
    });

    it('undoes the work of a failed attempt and tries again later', async () => {
      failuresLeft = 1;
      await post(result());
      const start = new Date();

      expect(await t.flushWebhooks(start)).toBe(1);
      expect(await stored()).toMatchObject([{ attempts: 1, processedAt: null, failedAt: null }]);
      expect(await t.prisma.featureFlag.count()).toBe(0);

      // Not again at once: the partner or our own database may need a moment.
      expect(await t.flushWebhooks(start)).toBe(0);

      expect(await t.flushWebhooks(new Date(start.getTime() + MINUTE))).toBe(1);
      expect(handled).toHaveLength(1);
      expect(await t.prisma.featureFlag.count()).toBe(1);
      expect((await stored())[0]?.processedAt).toBeInstanceOf(Date);
    });

    it('waits and tries again when the message matches nothing yet', async () => {
      await post(webhook('lab', { reference: 'LAB-not-recorded-yet' }));
      await t.flushWebhooks();
      expect(await stored()).toMatchObject([{ attempts: 1, processedAt: null }]);
      expect(handled).toEqual([]);
    });

    it('gives up after eight attempts, and tries again when someone clears the failure', async () => {
      failuresLeft = 8;
      await post(result());
      let at = Date.now();
      for (let attempt = 1; attempt <= 8; attempt += 1) {
        at += 10 * MINUTE;
        expect(await t.flushWebhooks(new Date(at))).toBe(1);
      }
      const [failed] = await stored();
      expect(failed).toMatchObject({ attempts: 8, processedAt: null });
      expect(failed?.failedAt).toBeInstanceOf(Date);
      expect(await t.flushWebhooks(new Date(at + 24 * 60 * MINUTE))).toBe(0);

      await t.prisma.webhookDelivery.updateMany({ data: { failedAt: null } });
      expect(await t.flushWebhooks(new Date(at + 24 * 60 * MINUTE))).toBe(1);
      expect(handled).toHaveLength(1);
    });

    it('keeps a message for a partner that has no processor yet', async () => {
      await post(webhook('pharmacy', { group }));
      expect(await t.flushWebhooks()).toBe(0);
      expect(await stored()).toMatchObject([{ attempts: 0, processedAt: null, failedAt: null }]);
    });

    it('logs IDs only, whatever the body and the error say', async () => {
      const lines: unknown[] = [];
      const spies = (['log', 'warn', 'error'] as const).map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation((...args) => void lines.push(args)),
      );
      try {
        failuresLeft = 1;
        const hook = result({ name: 'Jane Example', value: '5.4 mmol/L' });
        await post(hook);
        await t.flushWebhooks();
        const [row] = await stored();

        const written = JSON.stringify(lines);
        expect(written).toContain(hook.deliveryId);
        expect(written).toContain(row?.id);
        expect(written).toContain('will try again');
        expect(written).not.toContain('Jane');
        expect(written).not.toContain('mmol');
        expect(written).not.toContain('could not file');
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });
  });
});
