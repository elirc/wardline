import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from './env';

export interface OutgoingMessage {
  channel: 'email' | 'sms';
  to: string;
  subject?: string;
  body: string;
}

const TIMEOUT_MS = 4_000;

/**
 * Sends email and SMS through the provider. Call it from an event consumer or a job, never
 * while a person waits for an answer. It throws when the provider does not accept the
 * message, so the queue tries again.
 */
@Injectable()
export class MessageGateway {
  constructor(@Inject(ENV) private readonly env: Env) {}

  /**
   * `key` names one message: the provider sends it once however often it is asked. Use the
   * event's ID only when a retry sends the very same text.
   */
  async send(message: OutgoingMessage, key: string): Promise<void> {
    const response = await fetch(new URL('/messages', this.env.PARTNERS_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // The status only. The answer could repeat the address or the text.
    if (!response.ok) throw new Error(`The message provider answered ${response.status}`);
  }
}
