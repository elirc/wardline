import { Inject } from '@nestjs/common';
import { PASSWORD_RESET_PATH } from '@wardline/contracts';
import type { Db } from '@wardline/db';
import type { DomainEvent } from '@wardline/events';
import type { TenantContext } from '../../platform/context';
import { ENV, type Env } from '../../platform/env';
import { EventConsumer, OnEvent } from '../../platform/events';
import { MessageGateway } from '../../platform/messages';
import { hashCode, hashToken, newCode, newToken } from './secrets';

const CODE_MS = 10 * 60_000;
const TRIES = 5;
const LINK_MS = 60 * 60_000;

/**
 * Makes sign-in codes and reset links and sends them. The secret is made here, at the moment
 * it is sent, so it is never in the outbox or in a queue: the database keeps a hash, and the
 * readable form exists only in these methods and in the message. If sending fails the hash
 * is rolled back with it, and the retry makes a new secret.
 *
 * A retry of a code is therefore a new message, with a key of its own. With the event's ID
 * as the key, a provider that had taken the first message would drop the second as a repeat,
 * and the person would hold only a code that no longer works. Now and then they get two
 * messages instead, and the newest is the one that works.
 */
@EventConsumer('identity.messages')
export class IdentityMessages {
  constructor(
    private readonly gateway: MessageGateway,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @OnEvent('account.mfa-code-requested')
  async sendCode(_ctx: TenantContext, tx: Db, event: DomainEvent<'account.mfa-code-requested'>) {
    const { accountId, sessionId } = event.payload;
    const account = await tx.account.findFirst({ where: { id: accountId, status: 'active' } });
    if (!account) return;
    const code = newCode();
    const codeHash = hashCode(sessionId, code);
    await tx.mfaFactor.updateMany({
      where: { accountId },
      data: {
        codeHash,
        codeExpiresAt: new Date(Date.now() + CODE_MS),
        attemptsLeft: TRIES,
      },
    });
    await this.gateway.send(
      {
        channel: 'email',
        to: account.email,
        subject: 'Your Wardline sign-in code',
        body: `Your sign-in code is ${code}. It works for ten minutes. If you have more than one, use the newest.`,
      },
      // One key per code. The provider reads the code in the message anyway.
      `${event.id}.${codeHash.slice(0, 16)}`,
    );
  }

  @OnEvent('account.password-reset-requested')
  async sendResetLink(
    _ctx: TenantContext,
    tx: Db,
    event: DomainEvent<'account.password-reset-requested'>,
  ) {
    const { accountId } = event.payload;
    const account = await tx.account.findFirst({
      where: { id: accountId, status: { not: 'disabled' } },
    });
    if (!account) return;
    const token = newToken();
    await tx.passwordReset.create({
      data: {
        clinicGroupId: account.clinicGroupId,
        accountId,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + LINK_MS),
      },
    });
    const { PORTAL_WEB_ORIGIN, STAFF_WEB_ORIGIN } = this.env;
    const app = account.kind === 'patient' ? PORTAL_WEB_ORIGIN : STAFF_WEB_ORIGIN;
    const link = new URL(`${PASSWORD_RESET_PATH}/${token}`, app);
    await this.gateway.send(
      {
        channel: 'email',
        to: account.email,
        subject: 'Choose a new Wardline password',
        body: `Open this link to choose a new password. It works once, for one hour.\n\n${link}`,
      },
      event.id,
    );
  }
}
