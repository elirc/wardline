import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Logger, type Provider } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Db } from '@wardline/db';
// The partner's side of the contract. Signing with its code keeps the two from drifting apart.
import { sign, webhook, WebhookSender, type Webhook } from '../../../mock-partners/src/webhooks';
import { AppModule } from '../../src/app.module';
import { Database } from '../../src/platform/database';
import { WebhookProcessor, type PartnerMessage, type Prepared } from '../../src/platform/webhooks';
import { startApp, type TenantContext, type TestApp } from '../app';

const SECRETS = {
  lab: 'test-lab-webhook-secret',
  pharmacy: 'test-pharmacy-secret',
  clearinghouse: 'test-clearinghouse-secret',
};
const secretOf = (partner: string) =>
  (SECRETS as Record<string, string | undefined>)[partner] ?? 'no-such-secret';
const LAB_BEFORE = 'test-lab-secret-before';
const MINUTE = 60_000;

interface LabUpdate {
  reference: string;
  status: string;
}

let failuresLeft = 0;
let whilePreparing: (() => Promise<void>) | undefined;
const handled: { message: PartnerMessage; data: LabUpdate }[] = [];

/**
 * Stands in for a domain. A feature flag plays the order that we sent to the lab: its key is
 * the reference we gave the partner, and it is switched on when the lab's answer is filed.
 */
@WebhookProcessor('lab')
class ProbeProcessor implements WebhookProcessor<LabUpdate> {
  constructor(private readonly db: Database) {}

  async prepare({ payload }: PartnerMessage): Promise<Prepared<LabUpdate>> {
    await whilePreparing?.();
    const { reference, status } = payload as Partial<LabUpdate>;
    if (typeof reference !== 'string' || typeof status !== 'string') return 'ignore';
    // The group comes from our own row, and never from anything the partner sent.
    const ours = await this.db.unscoped.featureFlag.findFirst({ where: { key: reference } });
    return ours ? { clinicGroupId: ours.clinicGroupId, data: { reference, status } } : 'later';
  }

  async process(_ctx: TenantContext, tx: Db, message: PartnerMessage, data: LabUpdate) {
    await tx.featureFlag.updateMany({ where: { key: data.reference }, data: { enabled: true } });
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      const { name } = message.payload as { name?: string };
      throw new Error(`could not file the result for ${name}`);
    }
    handled.push({ message, data });
  }
}

@WebhookProcessor('lab')
class SecondLabProcessor extends ProbeProcessor {}

@WebhookProcessor('pharmacy')
class HalfAProcessor {
  async prepare() {
    return 'ignore' as const;
  }
}

interface Changes {
  /** The path it is posted to, when that is not the partner who signed. */
  path?: string;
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
  let references = 0;
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  const post = (hook: Webhook, { path, secret, timestamp, sent = {} }: Changes = {}) => {
    const signedAt = timestamp ?? nowSeconds();
    return t
      .http()
      .post(`/api/v1/webhooks/${path ?? hook.partner}`)
      .set('content-type', sent.type ?? 'application/json')
      .set('x-delivery-id', sent.deliveryId ?? hook.deliveryId)
      .set('x-timestamp', String(sent.timestamp ?? signedAt))
      .set('x-signature', sign(secret ?? secretOf(hook.partner), signedAt, hook))
      .send(sent.body ?? hook.body);
  };
  const stored = () => t.prisma.webhookDelivery.findMany({ orderBy: { receivedAt: 'asc' } });
  const flags = () => t.prisma.featureFlag.findMany({ orderBy: { key: 'asc' } });
  /** Our record of an order that went to the lab, in this group or another. */
  const ordered = async (clinicGroupId = group) => {
    const reference = `LAB-${(references += 1)}`;
    await t.prisma.featureFlag.create({ data: { clinicGroupId, key: reference } });
    return reference;
  };
  /** The lab's answer to a new order of ours. */
  const result = async (more: object = {}) =>
    webhook('lab', { reference: await ordered(), status: 'completed', ...more });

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
    whilePreparing = undefined;
    group = (await t.make.group()).id;
  });

  describe('receiving', () => {
    it('stores what the partner sends, exactly, and leaves the work for later', async () => {
      const hook = webhook('lab', { reference: 'LAB-0', note: 'spaces  and "quotes" stay' });
      const sender = new WebhookSender({
        url: `${base}/api/v1/webhooks`,
        secrets: SECRETS,
        behaviour: { maxDelayMs: 0, repeatRate: 0, failureRate: 0 },
      });
      await expect(sender.deliver(hook)).resolves.toBe(true);
      expect(await stored()).toMatchObject([
        {
          partner: 'lab',
          deliveryId: hook.deliveryId,
          body: hook.body,
          processedAt: null,
          outcome: null,
          clinicGroupId: null,
        },
      ]);
      expect(handled).toEqual([]);
    });

    it('answers 202 with nothing in the body', async () => {
      const response = await post(await result());
      expect(response.status).toBe(202);
      expect(response.text).toBe('');
    });

    it.each<[string, Changes]>([
      ['is signed with a secret that is nobody’s', { secret: 'somebody-elses-secret' }],
      ['has a changed body', { sent: { body: '{"reference":"another"}' } }],
      ['has a changed delivery ID', { sent: { deliveryId: 'a-new-delivery' } }],
      ['has a changed time', { timestamp: 1_000_000_000, sent: { timestamp: nowSeconds() } }],
    ])('refuses a webhook that %s', async (_what, changes) => {
      const response = await post(await result(), changes);
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('webhook-signature-invalid');
      expect(await stored()).toEqual([]);
    });

    it('refuses a webhook without the signed headers', async () => {
      const response = await t
        .http()
        .post('/api/v1/webhooks/lab')
        .set('content-type', 'application/json')
        .send((await result()).body);
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('webhook-signature-invalid');
      expect(await stored()).toEqual([]);
    });

    it.each([
      ['older than five minutes', -(5 * 60 + 30)],
      ['from more than five minutes ahead', 5 * 60 + 30],
    ])('refuses a correctly signed webhook that is %s', async (_what, offset) => {
      const response = await post(await result(), { timestamp: nowSeconds() + offset });
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('webhook-timestamp-out-of-range');
      expect(await stored()).toEqual([]);
    });

    it('accepts a webhook that took four minutes to arrive', async () => {
      const response = await post(await result(), { timestamp: nowSeconds() - 4 * 60 });
      expect(response.status).toBe(202);
    });

    it('never repeats what was sent in a refusal', async () => {
      const hook = await result({ name: 'Jane Example' });
      const response = await post(hook, { secret: 'somebody-elses-secret' });
      expect(response.text).not.toContain('Jane');
      expect(response.text).not.toContain(hook.deliveryId);
    });
  });

  describe('one partner cannot speak for another', () => {
    it('refuses what the lab signed for the clearinghouse’s path', async () => {
      const forged = webhook('clearinghouse', { claim: 'CLM-1', status: 'paid' });
      const response = await post(forged, { secret: SECRETS.lab });
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('webhook-signature-invalid');
      expect(await stored()).toEqual([]);
    });

    it('refuses a captured lab delivery on the pharmacy’s path', async () => {
      const hook = await result();
      expect((await post(hook)).status).toBe(202);
      const replayed = await post(hook, { path: 'pharmacy' });
      expect(replayed.status).toBe(403);
      expect(await stored()).toHaveLength(1);
    });

    it('refuses it even if both partners had the same secret', async () => {
      // The partner's name is inside the signature, so the path has to match what was signed.
      const hook = await result();
      const replayed = await post(hook, { path: 'pharmacy', secret: SECRETS.pharmacy });
      expect(replayed.status).toBe(403);
      expect(await stored()).toEqual([]);
    });

    it('accepts the lab’s previous secret during a rotation, and only from the lab', async () => {
      expect((await post(await result(), { secret: LAB_BEFORE })).status).toBe(202);
      const pharmacy = webhook('pharmacy', { reference: 'RX-1' });
      expect((await post(pharmacy, { secret: LAB_BEFORE })).status).toBe(403);
      expect(await stored()).toHaveLength(1);
    });

    it('treats a name that is not a partner like any other bad signature', async () => {
      const response = await post(webhook('florist', {}), { secret: SECRETS.lab });
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('webhook-signature-invalid');
    });

    it('lets two partners use the same delivery ID', async () => {
      const hook = await result();
      await post(hook);
      await post({ ...hook, partner: 'pharmacy' });
      expect((await stored()).map((row) => row.partner).sort()).toEqual(['lab', 'pharmacy']);
    });
  });

  describe('a body the worker could not read', () => {
    /**
     * Signs and sends bytes as a partner's own encoder would. Through fetch, because the test
     * client turns a buffer with a JSON content type into JSON of its own.
     */
    const postBytes = async (bytes: Buffer, type: string) => {
      const hook = await result();
      const timestamp = nowSeconds();
      const signature = createHmac('sha256', SECRETS.lab)
        .update(`${timestamp}.lab.${hook.deliveryId}.`)
        .update(bytes)
        .digest('hex');
      const response = await fetch(`${base}/api/v1/webhooks/lab`, {
        method: 'POST',
        headers: {
          'content-type': type,
          'x-delivery-id': hook.deliveryId,
          'x-timestamp': String(timestamp),
          'x-signature': signature,
        },
        body: new Uint8Array(bytes),
      });
      const text = await response.text();
      return { status: response.status, body: (text ? JSON.parse(text) : {}) as { code?: string } };
    };

    it('is refused when it is not valid JSON, even when it is signed', async () => {
      const response = await post({ ...(await result()), body: '{"reference": ' });
      expect(response.status).toBe(400);
      expect(await stored()).toEqual([]);
    });

    it('is stored when the same bytes are plain UTF-8', async () => {
      const plain = Buffer.from((await result()).body, 'utf8');
      const response = await postBytes(plain, 'application/json');
      expect(response.status).toBe(202);
    });

    it('is refused when it starts with a byte order mark', async () => {
      const text = `\uFEFF${(await result()).body}`;
      const response = await postBytes(Buffer.from(text, 'utf8'), 'application/json');
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('webhook-body-invalid');
      expect(await stored()).toEqual([]);
    });

    it('is refused when it is JSON in UTF-16', async () => {
      const text = `\uFEFF${(await result()).body}`;
      const response = await postBytes(
        Buffer.from(text, 'utf16le'),
        'application/json; charset=utf-16',
      );
      expect(response.status).toBe(415);
      expect(await stored()).toEqual([]);
    });

    it('is refused when it is not sent as JSON', async () => {
      const response = await post(await result(), { sent: { type: 'text/plain' } });
      expect(response.status).toBe(415);
      expect(await stored()).toEqual([]);
    });

    it('is fine when it says UTF-8 out loud', async () => {
      const type = 'application/json; charset=UTF-8';
      expect((await post(await result(), { sent: { type } })).status).toBe(202);
    });
  });

  describe('repeats', () => {
    it('stores and processes a repeated delivery once', async () => {
      const hook = await result();
      expect((await post(hook)).status).toBe(202);
      expect((await post(hook)).status).toBe(202);
      expect(await stored()).toHaveLength(1);

      await t.flushWebhooks();
      // Partners also repeat a delivery long after the first one was dealt with.
      expect((await post(hook)).status).toBe(202);
      await t.flushWebhooks();

      expect(await stored()).toHaveLength(1);
      expect(handled.map(({ message }) => message.deliveryId)).toEqual([hook.deliveryId]);
    });

    it('stores one of several copies that arrive at the same moment', async () => {
      const hook = await result();
      const responses = await Promise.all(Array.from({ length: 6 }, () => post(hook)));
      expect(responses.map((response) => response.status)).toEqual(Array(6).fill(202));
      expect(await stored()).toHaveLength(1);
    });

    it('processes a delivery once when two workers pick it up together', async () => {
      await post(await result());
      await Promise.all([t.flushWebhooks(), t.flushWebhooks(), t.flushWebhooks()]);
      expect(handled).toHaveLength(1);
      expect(await stored()).toMatchObject([{ attempts: 1, outcome: 'processed' }]);
    });
  });

  describe('processing', () => {
    it('gives the processor its checked data, inside the group that our own row names', async () => {
      const other = await t.make.group();
      const ours = await result();
      const theirs = webhook('lab', { reference: await ordered(other.id), status: 'received' });
      await post(ours);
      await post(theirs);
      expect(await t.flushWebhooks()).toBe(2);

      const rows = await stored();
      expect(handled[0]).toEqual({
        message: {
          id: rows[0]?.id,
          partner: 'lab',
          deliveryId: ours.deliveryId,
          receivedAt: rows[0]?.receivedAt,
          payload: JSON.parse(ours.body),
        },
        data: JSON.parse(ours.body),
      });
      expect(handled[1]?.data.status).toBe('received');
      expect(rows).toMatchObject([
        { outcome: 'processed', clinicGroupId: group, attempts: 1 },
        { outcome: 'processed', clinicGroupId: other.id, attempts: 1 },
      ]);
      expect(rows.every((row) => row.processedAt)).toBe(true);
      expect((await flags()).map((flag) => flag.enabled)).toEqual([true, true]);
      expect(await t.flushWebhooks()).toBe(0);
    });

    it('cannot be sent into another group by what the payload says', async () => {
      const other = await t.make.group();
      const reference = await ordered();
      // The partner names another group. Nothing reads that.
      await post(webhook('lab', { reference, status: 'completed', group: other.id }));
      await t.flushWebhooks();
      expect(await stored()).toMatchObject([{ clinicGroupId: group }]);
    });

    it('undoes the work of a failed attempt and tries again later', async () => {
      failuresLeft = 1;
      await post(await result());
      const start = new Date();

      expect(await t.flushWebhooks(start)).toBe(1);
      expect(await stored()).toMatchObject([
        { attempts: 1, processedAt: null, outcome: null, failedAt: null },
      ]);
      expect((await flags())[0]?.enabled).toBe(false);

      // Not again at once: the partner or our own database may need a moment.
      expect(await t.flushWebhooks(start)).toBe(0);

      expect(await t.flushWebhooks(new Date(start.getTime() + MINUTE))).toBe(1);
      expect(handled).toHaveLength(1);
      expect((await flags())[0]?.enabled).toBe(true);
      expect(await stored()).toMatchObject([{ attempts: 2, outcome: 'processed' }]);
    });

    it('counts an attempt before the processor runs, so a crash in it is counted too', async () => {
      const seen: number[] = [];
      whilePreparing = async () => {
        seen.push((await stored())[0]?.attempts ?? -1);
      };
      await post(await result());
      await t.flushWebhooks();
      expect(seen).toEqual([1]);
    });

    it('waits when the message matches nothing yet, and files it once our row exists', async () => {
      const early = webhook('lab', { reference: 'LAB-early', status: 'completed' });
      await post(early);
      const start = new Date();
      await t.flushWebhooks(start);
      expect(await stored()).toMatchObject([{ attempts: 1, processedAt: null, failedAt: null }]);
      expect(handled).toEqual([]);

      await t.prisma.featureFlag.create({ data: { clinicGroupId: group, key: 'LAB-early' } });
      await t.flushWebhooks(new Date(start.getTime() + MINUTE));
      expect(handled).toHaveLength(1);
      expect(await stored()).toMatchObject([{ outcome: 'processed', clinicGroupId: group }]);
    });

    it('closes a message that its processor ignores, without trying again', async () => {
      await post(webhook('lab', { type: 'ping' }));
      expect(await t.flushWebhooks()).toBe(1);
      const [row] = await stored();
      expect(row).toMatchObject({
        attempts: 1,
        outcome: 'ignored',
        clinicGroupId: null,
        failedAt: null,
      });
      expect(row?.processedAt).toBeInstanceOf(Date);
      expect(handled).toEqual([]);
      expect(await t.flushWebhooks(new Date(Date.now() + 24 * 60 * MINUTE))).toBe(0);
    });

    it('gives up after eight attempts, and tries again when someone clears the failure', async () => {
      failuresLeft = 8;
      await post(await result());
      let at = Date.now();
      for (let attempt = 1; attempt <= 8; attempt += 1) {
        at += 10 * MINUTE;
        expect(await t.flushWebhooks(new Date(at))).toBe(1);
      }
      const [failed] = await stored();
      expect(failed).toMatchObject({ attempts: 8, processedAt: null });
      expect(failed?.failedAt).toBeInstanceOf(Date);
      const muchLater = new Date(at + 24 * 60 * MINUTE);
      expect(await t.flushWebhooks(muchLater)).toBe(0);

      await t.prisma.webhookDelivery.updateMany({ data: { failedAt: null } });
      expect(await t.flushWebhooks(muchLater)).toBe(1);
      expect(handled).toHaveLength(1);
      expect(await stored()).toMatchObject([{ outcome: 'processed', failedAt: null }]);
    });

    it('keeps a message for a partner that has no processor yet', async () => {
      await post(webhook('pharmacy', { reference: 'RX-1' }));
      expect(await t.flushWebhooks()).toBe(0);
      expect(await stored()).toMatchObject([{ attempts: 0, processedAt: null, failedAt: null }]);
    });

    it('logs IDs only, whatever the body and the error say', async () => {
      const lines: { level: string; args: unknown[] }[] = [];
      const spies = (['log', 'warn', 'error'] as const).map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((...args) => void lines.push({ level, args })),
      );
      try {
        failuresLeft = 1;
        const hook = await result({ name: 'Jane Example', value: '5.4 mmol/L' });
        await post(hook);
        await post(webhook('lab', { reference: 'LAB-unknown', status: 'x', name: 'Jane Example' }));
        await t.flushWebhooks();
        const [row] = await stored();

        const written = JSON.stringify(lines);
        expect(written).toContain(hook.deliveryId);
        expect(written).toContain(row?.id);
        expect(written).toContain('will try again');
        expect(written).not.toContain('Jane');
        expect(written).not.toContain('mmol');
        expect(written).not.toContain('could not file');
        // "Nothing matches yet" is expected, so it is a warning without a stack.
        const warning = lines.find(({ level }) => level === 'warn');
        expect(JSON.stringify(warning)).toContain('matches nothing yet');
        expect(JSON.stringify(warning)).not.toContain('fault');
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });
  });
});

describe('a faulty set of webhook processors', () => {
  const starting = async (providers: Provider[]) => {
    const module = await Test.createTestingModule({ imports: [AppModule], providers }).compile();
    try {
      await module.createNestApplication({ logger: false }).init();
    } finally {
      await module.close().catch(() => undefined);
    }
  };

  it('stops the application from starting when two handle one partner', async () => {
    await expect(starting([ProbeProcessor, SecondLabProcessor])).rejects.toThrow(
      'Two processors handle lab',
    );
  });

  it('stops the application from starting when a method is missing', async () => {
    await expect(starting([HalfAProcessor])).rejects.toThrow('needs prepare and process');
  });
});
