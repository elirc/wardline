import type { Db } from '@wardline/db';
import type { DomainEvent } from '@wardline/events';
import type { TenantContext } from '../../platform/context';
import { EventConsumer, OnEvent } from '../../platform/events';
import { MessageGateway } from '../../platform/messages';
import { hashCode, newCode } from './secrets';

const CODE_MS = 10 * 60_000;
const TRIES = 5;

/**
 * Makes sign-in codes and sends them. The secret is made here, at the moment it is sent, so
 * it is never in the outbox or in a queue: the database keeps a hash, and the readable form
 * exists only in this method and in the message. If sending fails the hash is rolled back
 * with it, and the retry makes a new code.
 */
@EventConsumer('identity.messages')
export class IdentityMessages {
  constructor(private readonly gateway: MessageGateway) {}

  @OnEvent('account.mfa-code-requested')
  async sendCode(_ctx: TenantContext, tx: Db, event: DomainEvent<'account.mfa-code-requested'>) {
    const { accountId, sessionId } = event.payload;
    const account = await tx.account.findFirst({ where: { id: accountId, status: 'active' } });
    if (!account) return;
    const code = newCode();
    await tx.mfaFactor.updateMany({
      where: { accountId },
      data: {
        codeHash: hashCode(sessionId, code),
        codeExpiresAt: new Date(Date.now() + CODE_MS),
        attemptsLeft: TRIES,
      },
    });
    await this.gateway.send(
      {
        channel: 'email',
        to: account.email,
        subject: 'Your Wardline sign-in code',
        body: `Your sign-in code is ${code}. It works for ten minutes.`,
      },
      event.id,
    );
  }
}
