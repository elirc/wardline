import { Inject } from '@nestjs/common';
import { PASSWORD_RESET_PATH } from '@wardline/contracts';
import type { Db } from '@wardline/db';
import type { DomainEvent } from '@wardline/events';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { ENV, type Env } from '../../platform/env';
import { EventConsumer, OnEvent } from '../../platform/events';
import { MessageGateway } from '../../platform/messages';
import { hashCode, hashToken, newCode, newToken } from './secrets';

const CODE_MS = 10 * 60_000;
const TRIES = 5;
const LINK_MS = 60 * 60_000;
/** Long enough to be opened after a weekend. */
const INVITATION_MS = 7 * 24 * 60 * 60_000;
const QUIET_MS = 2 * 60_000;

/**
 * Makes sign-in codes and reset links and sends them. The secret is made here, at the moment
 * it is sent, so it is never in the outbox or in a queue: the database keeps a hash, and the
 * readable form exists only in these methods and in the message.
 *
 * If sending a code fails, its hash is rolled back with it and the retry makes a new code.
 * A retry of a code is therefore a new message, with a key of its own. With the event's ID
 * as the key, a provider that had taken the first message would drop the second as a repeat,
 * and the person would hold only a code that no longer works. Now and then they get two
 * messages instead, and the newest is the one that works.
 */
@EventConsumer('identity.messages')
export class IdentityMessages {
  constructor(
    private readonly gateway: MessageGateway,
    private readonly db: Database,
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

  /**
   * The row with the token's hash is committed by itself, before the message is sent and
   * outside `tx`. A send can look failed after the provider took the message, and that link
   * is then in a mailbox: its hash must not be rolled back with the rest. A row whose message
   * never left is harmless, because nobody has seen its token. So a repeated job adds a
   * second link and both work, and each goes out under a key of its own.
   */
  @OnEvent('account.password-reset-requested')
  async sendResetLink(
    ctx: TenantContext,
    tx: Db,
    event: DomainEvent<'account.password-reset-requested'>,
  ) {
    const { accountId } = event.payload;
    const account = await tx.account.findFirst({
      where: { id: accountId, status: { not: 'disabled' } },
    });
    if (!account) return;
    const invitation = event.payload.invitation === true && account.status === 'invited';
    const token = newToken();
    const tokenHash = hashToken(token);
    const { id } = await this.db.for(ctx).passwordReset.create({
      data: {
        clinicGroupId: account.clinicGroupId,
        accountId,
        eventId: event.id,
        tokenHash,
        expiresAt: new Date(Date.now() + (invitation ? INVITATION_MS : LINK_MS)),
      },
    });
    // One message per account in two minutes, however many addresses ask and whether or not
    // Redis is there to count them. The caller of the route cannot see this happen. Links of
    // this same event are earlier tries of this job, and an invitation comes from an admin.
    const earlier = await tx.passwordReset.count({
      where: {
        accountId,
        id: { lt: id },
        usedAt: null,
        createdAt: { gt: new Date(Date.now() - QUIET_MS) },
        OR: [{ eventId: null }, { eventId: { not: event.id } }],
      },
    });
    if (earlier > 0 && !event.payload.invitation) {
      // Nobody will see this token. Left in place it would count as a message, and someone
      // who keeps asking could keep the real owner from ever getting a link.
      await this.db.for(ctx).passwordReset.delete({ where: { id } });
      return;
    }

    const { PORTAL_WEB_ORIGIN, STAFF_WEB_ORIGIN } = this.env;
    const app = account.kind === 'patient' ? PORTAL_WEB_ORIGIN : STAFF_WEB_ORIGIN;
    const link = new URL(`${PASSWORD_RESET_PATH}/${token}`, app);
    const text = invitation
      ? {
          subject: 'Your Wardline account is ready',
          body: `An account has been made for you at Wardline. Open this link to choose your password. It works once, for seven days.\n\n${link}`,
        }
      : {
          subject: 'Choose a new Wardline password',
          body: `Open this link to choose a new password. It works once, for one hour.\n\n${link}`,
        };
    await this.gateway.send(
      { channel: 'email', to: account.email, ...text },
      `${event.id}.${tokenHash.slice(0, 16)}`,
    );
  }
}
