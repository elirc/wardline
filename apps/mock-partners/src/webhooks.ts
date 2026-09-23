import { createHmac, randomUUID } from 'node:crypto';

export interface Webhook {
  /** Stays the same when the webhook is sent again. */
  deliveryId: string;
  partner: string;
  body: string;
}

/** Signs `timestamp.body`, so neither can be changed or replayed later. */
export function sign(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export function webhook(partner: string, payload: unknown): Webhook {
  return { deliveryId: randomUUID(), partner, body: JSON.stringify(payload) };
}

export interface Behaviour {
  /** Longest wait before a webhook is sent. */
  maxDelayMs: number;
  /** Chance that a webhook is sent twice, from 0 to 1. */
  repeatRate: number;
  /** Chance that a request to a partner fails with 503, from 0 to 1. */
  failureRate: number;
}

interface Options {
  url: string;
  secret: string;
  behaviour: Behaviour;
  random?: () => number;
  send?: typeof fetch;
  log?: (message: string) => void;
}

/**
 * Sends webhooks the way real partners do: late, sometimes twice, and in no fixed order. Each
 * one waits its own random time, so two sent together can arrive the other way round.
 */
export class WebhookSender {
  constructor(private readonly options: Options) {}

  schedule(hook: Webhook): void {
    const { behaviour, random = Math.random } = this.options;
    const times = random() < behaviour.repeatRate ? 2 : 1;
    for (let n = 0; n < times; n += 1) {
      setTimeout(() => void this.deliver(hook), random() * behaviour.maxDelayMs);
    }
  }

  /** Tries five times with growing waits, and then gives up like a real partner would. */
  async deliver(hook: Webhook, attempt = 1): Promise<boolean> {
    const { url, secret, send = fetch, log = () => {} } = this.options;
    const timestamp = Math.floor(Date.now() / 1000);
    try {
      const response = await send(`${url}/${hook.partner}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-delivery-id': hook.deliveryId,
          'x-timestamp': String(timestamp),
          'x-signature': sign(secret, timestamp, hook.body),
        },
        body: hook.body,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return true;
      log(`${hook.partner} ${hook.deliveryId}: attempt ${attempt} answered ${response.status}`);
    } catch {
      log(`${hook.partner} ${hook.deliveryId}: attempt ${attempt} got no answer`);
    }
    if (attempt >= 5) return false;
    await new Promise((resolve) => setTimeout(resolve, 2 ** attempt * 500).unref());
    return this.deliver(hook, attempt + 1);
  }
}
