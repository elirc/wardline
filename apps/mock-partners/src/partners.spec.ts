import type { AddressInfo } from 'node:net';
import { Outbox } from './messages';
import { createPartnerServer } from './server';
import { sign, webhook, WebhookSender, type Behaviour, type Webhook } from './webhooks';

const steady: Behaviour = { maxDelayMs: 0, repeatRate: 0, failureRate: 0 };

describe('webhook sender', () => {
  const hook = webhook('lab', { status: 'completed' });
  const secrets = { lab: 's' };

  it('signs the time, the delivery ID and the exact body', async () => {
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    const send = async (url: unknown, init?: RequestInit) => {
      sent.push({
        url: String(url),
        ...(init as { headers: Record<string, string>; body: string }),
      });
      return new Response(null, { status: 202 });
    };
    const sender = new WebhookSender({ url: 'http://api', secrets, behaviour: steady, send });
    await expect(sender.deliver(hook)).resolves.toBe(true);
    expect(sent[0]?.url).toBe('http://api/lab');
    expect(sent[0]?.headers['x-signature']).toBe(
      sign('s', Number(sent[0]?.headers['x-timestamp']), hook),
    );
    expect(sign('s', 1, hook)).not.toBe(sign('s', 1, { ...hook, deliveryId: 'another' }));
    expect(sign('s', 1, hook)).not.toBe(sign('s', 1, { ...hook, partner: 'pharmacy' }));
  });

  it('sends nothing for a partner whose secret it does not have', async () => {
    const send = jest.fn();
    const sender = new WebhookSender({ url: 'http://api', secrets, behaviour: steady, send });
    await expect(sender.deliver(webhook('pharmacy', {}), 5)).resolves.toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the delivery ID when it sends again', async () => {
    const ids: (string | undefined)[] = [];
    const send = async (_url: unknown, init?: RequestInit) => {
      ids.push((init?.headers as Record<string, string>)['x-delivery-id']);
      return new Response(null, { status: 202 });
    };
    const behaviour = { ...steady, repeatRate: 1 };
    new WebhookSender({ url: 'http://api', secrets, behaviour, send }).schedule(hook);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ids).toEqual([hook.deliveryId, hook.deliveryId]);
  });
});

describe('partner server', () => {
  let calls = 0;
  let luck = 1;
  const scheduled: Webhook[] = [];
  const server = createPartnerServer({
    behaviour: { ...steady, failureRate: 0.5 },
    random: () => luck,
    outbox: new Outbox(),
    sender: { schedule: (hook) => void scheduled.push(hook) },
    routes: {
      'POST /lab/orders': () => ({ status: 201, body: { reference: `LAB-${(calls += 1)}` } }),
    },
  });
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  const order = (key?: string) =>
    fetch(`${base}/lab/orders`, {
      method: 'POST',
      headers: key ? { 'idempotency-key': key } : {},
      body: '{}',
    });

  it('gives a repeated request the first answer', async () => {
    const first = await (await order('a')).json();
    expect(await (await order('a')).json()).toEqual(first);
    expect(await (await order('b')).json()).not.toEqual(first);
    expect((await order()).status).toBe(400);
  });

  it.each([
    ['before it does the work', 0, 0],
    ['after it did the work', 0.3, 1],
  ])('can fail %s, and a retry never does it twice', async (when, unlucky, done) => {
    const before = calls;
    luck = unlucky;
    expect((await order(when)).status).toBe(503);
    expect(calls - before).toBe(done);
    luck = 1;
    expect((await order(when)).status).toBe(201);
    expect(calls - before).toBe(1);
  });

  it('sends a webhook by hand, as the partner in the path', async () => {
    const body = JSON.stringify({ status: 'completed' });
    const sent = await fetch(`${base}/send/lab`, { method: 'POST', body });
    expect(sent.status).toBe(202);
    const { deliveryId } = (await sent.json()) as { deliveryId: string };
    expect(scheduled).toEqual([{ deliveryId, partner: 'lab', body }]);
  });

  it('shows messages without running what is in them', async () => {
    const sent = await fetch(`${base}/messages`, {
      method: 'POST',
      body: JSON.stringify({ channel: 'sms', to: '555-0100', body: '<script>alert(1)</script>' }),
    });
    expect(sent.status).toBe(202);
    const page = await (await fetch(base)).text();
    expect(page).toContain('555-0100');
    expect(page).not.toContain('<script>');
  });
});
