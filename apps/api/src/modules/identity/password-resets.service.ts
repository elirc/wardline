import { Injectable } from '@nestjs/common';
import type { PasswordResetRequest } from '@wardline/contracts';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { notFound } from '../../platform/problem';
import { RateLimiter, type Limit } from '../../platform/rate-limit';
import { Passwords } from './passwords';
import { hashToken } from './secrets';
import { SessionService } from './sessions';

const REQUEST_LIMIT: Limit = { name: 'password-reset', max: 5, windowSeconds: 60 };

/** Like sign-in, this runs before anyone is signed in, on the unscoped client. */
@Injectable()
export class PasswordResetService {
  constructor(
    private readonly db: Database,
    private readonly outbox: Outbox,
    private readonly limiter: RateLimiter,
    private readonly passwords: Passwords,
    private readonly sessions: SessionService,
  ) {}

  /** Asks for a link by email. The caller learns nothing about whether the account exists. */
  async request({ group, email }: PasswordResetRequest, address: string): Promise<void> {
    await this.limiter.count(REQUEST_LIMIT, address);
    // One person can hold a staff account and a patient account with one address. The request
    // does not say which is meant, so each gets its own link.
    const accounts = await this.db.unscoped.account.findMany({
      where: { email, clinicGroup: { slug: group }, status: { not: 'disabled' } },
    });
    for (const account of accounts) {
      await this.outbox.publish(account, this.db.unscoped, 'account.password-reset-requested', {
        accountId: account.id,
      });
    }
  }

  /** Sets the password from a link, once, and signs the account out everywhere. */
  async complete(token: string, password: string): Promise<void> {
    const { passwordReset } = this.db.unscoped;
    const reset = await passwordReset.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { account: true },
    });
    const usable = reset && !reset.usedAt && reset.expiresAt > new Date();
    if (!usable || reset.account.status === 'disabled') throw notFound('password-reset');
    // Hashed only for a real link, so a stranger cannot make the server do this work.
    const passwordHash = await this.passwords.hash(password);
    const { accountId } = reset;

    await this.db.unscoped.$transaction(async (tx) => {
      const usedAt = new Date();
      // The account first, by the lock order in sign-in.service.ts. Two links of one account
      // used together then wait for each other here, and the second finds its link spent.
      // Whoever reads the mailbox owns the account, so a lock ends and an invitation is accepted.
      const changed = await tx.account.updateMany({
        where: { id: accountId, status: { not: 'disabled' } },
        data: { passwordHash, failedAttempts: 0, lockedUntil: null, status: 'active' },
      });
      const mine = await tx.passwordReset.updateMany({
        where: { id: reset.id, usedAt: null },
        data: { usedAt },
      });
      if (changed.count === 0 || mine.count === 0) throw notFound('password-reset');
      // Older links of the account stop working too.
      await tx.passwordReset.updateMany({ where: { accountId, usedAt: null }, data: { usedAt } });
      await this.sessions.endAll(tx, accountId);
    });
  }
}
