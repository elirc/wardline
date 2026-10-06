import { Injectable } from '@nestjs/common';
import type { Db } from '@wardline/db';
import type { TenantContext } from '../../platform/context';
import { Outbox } from '../../platform/events';
import { SessionService } from './sessions';

/** What other modules may ask of identity. */
@Injectable()
export class IdentityService {
  constructor(
    private readonly sessions: SessionService,
    private readonly outbox: Outbox,
  ) {}

  /**
   * Signs an account out everywhere, for example when the person leaves or loses a role that
   * should not wait for the idle limit. Pass the transaction that makes that change: the
   * sessions end if and only if it commits, and the next request with one of them gets a 401.
   * Returns how many sessions were open.
   */
  endSessions(_ctx: TenantContext, tx: Db, accountId: string): Promise<number> {
    return this.sessions.endAll(tx, accountId);
  }

  /**
   * Invites an account: emails it a link for choosing its first password. Meant for an
   * account with the status `invited`, in the caller's clinic group.
   *
   * - The message says that an account has been made, and the link works once, for seven
   *   days. Using it sets the password and makes the account `active`.
   * - Calling this again sends another invitation at once. The earlier link keeps working
   *   until one of them is used.
   * - For an account that is already `active`, the person gets the ordinary "choose a new
   *   password" message instead, with a link that lasts one hour. A `disabled` account, or
   *   one in another clinic group, gets nothing.
   * - The message leaves after the transaction commits, from the worker.
   */
  async sendPasswordLink(ctx: TenantContext, tx: Db, accountId: string): Promise<void> {
    await this.outbox.publish(ctx, tx, 'account.password-reset-requested', {
      accountId,
      invitation: true,
    });
  }

  /**
   * Opens the account of someone who is joining the staff. It cannot sign in until a password
   * is chosen for it. Returns the account's ID, or null when a staff account of this group
   * already has the address. A patient's account with the same address is no obstacle, and
   * the caller learns nothing about it.
   */
  async openStaffAccount(ctx: TenantContext, tx: Db, email: string): Promise<string | null> {
    const held = await tx.account.findFirst({
      where: { kind: 'staff', email },
      select: { id: true },
    });
    if (held) return null;
    const { id } = await tx.account.create({
      data: { clinicGroupId: ctx.clinicGroupId, kind: 'staff', status: 'invited', email },
    });
    return id;
  }

  /**
   * Closes an account for good and signs it out everywhere, for example when the person
   * leaves. Pass the transaction that makes that change.
   */
  async closeAccount(ctx: TenantContext, tx: Db, accountId: string): Promise<void> {
    await tx.account.update({ where: { id: accountId }, data: { status: 'disabled' } });
    await this.endSessions(ctx, tx, accountId);
  }

  /** The address each account signs in with. Callers decide who may see one. */
  async emailsOf(
    _ctx: TenantContext,
    db: Db,
    accountIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (accountIds.length === 0) return new Map();
    const accounts = await db.account.findMany({
      where: { id: { in: [...accountIds] } },
      select: { id: true, email: true },
    });
    return new Map(accounts.map(({ id, email }) => [id, email]));
  }
}
