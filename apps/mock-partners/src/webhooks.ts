import { createHmac, randomUUID } from 'node:crypto';

export interface Webhook {
  /** Stays the same when the webhook is sent again. */
  deliveryId: string;
  partner: string;
  body: string;
}

/**
 * Signs the time, the delivery ID and the exact body. The ID has to be inside: the receiver
 * recognises a repeat by it, so with an unsigned ID a captured webhook could be sent again as
 * a new one.
 */
export function sign(secret: string, timestamp: number, { deliveryId, body }: Webhook): string {
  return createHmac('sha256', secret).update(`${timestamp}.${deliveryId}.${body}`).digest('hex');
}

export function webhook(partner: string, payload: unknown): Webhook {
  return { deliveryId: randomUUID(), partner, body: JSON.stringify(payload) };
}

export interface Behaviour {
  /** Longest wait before a webhook is sent. */
  maxDelayMs: number;
  /** Chance that a webhook is sent twice, from 0 to 1. */
  repeatRate: number;
  /**
   * Chance that a request to a partner fails with 503, from 0 to 1. In half of those the work
   * was done and only the answer is lost.
   */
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

const toStderr = (message: string) => void process.stderr.write(`${message}\n`);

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

  /** Tries five times over about two and a half minutes, and then gives up as a partner would. */
  async deliver(hook: Webhook, attempt = 1): Promise<boolean> {
    const { url, secret, send = fetch, log = toStderr } = this.options;
    const timestamp = Math.floor(Date.now() / 1000);
    try {
      const response = await send(`${url}/${hook.partner}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-delivery-id': hook.deliveryId,
          'x-timestamp': String(timestamp),
          'x-signature': sign(secret, timestamp, hook),
        },
        body: hook.body,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return true;
      log(`${hook.partner} ${hook.deliveryId}: attempt ${attempt} answered ${response.status}`);
    } catch {
      log(`${hook.partner} ${hook.deliveryId}: attempt ${attempt} got no answer`);
    }
    if (attempt >= 5) {
      log(`${hook.partner} ${hook.deliveryId}: gave up`);
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 5 ** attempt * 200).unref());
    return this.deliver(hook, attempt + 1);
  }
}
