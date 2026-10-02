import { Injectable } from '@nestjs/common';
import type { Me, SignInRequest, SignInResponse } from '@wardline/contracts';
import type { Account, Db } from '@wardline/db';
import { canAnywhere, PERMISSIONS, type Subject } from '@wardline/permissions';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { ProblemError, unauthenticated, unprocessable } from '../../platform/problem';
import { RateLimiter, type Limit } from '../../platform/rate-limit';
import { Passwords } from './passwords';
import { hashCode, sameHash } from './secrets';
import { awaitsMfa, mfaRequired, SessionService, type LiveSession } from './sessions';

/*
 * LOCK ORDER. A transaction that writes to more than one identity table writes to the
 * account's row first, and to its factor, sessions and reset links after that. Sign-in, the
 * second step and a password reset then queue on the account and can never wait for each
 * other in a circle. A transaction that touches only one of the other tables needs no lock
 * on the account.
 */

/** Wardline's own operations staff have their accounts in this group. */
export const OPERATIONS_GROUP = 'wardline-operations';

const SIGN_IN_LIMIT: Limit = { name: 'sign-in', max: 10, windowSeconds: 60 };
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;

const invalidCredentials = () => new ProblemError(401, 'invalid-credentials');

/**
 * Signing in and out. These methods take no TenantContext, because they run before there is
 * one: they find the clinic group from what the person typed, on the unscoped client.
 */
@Injectable()
export class SignInService {
  constructor(
    private readonly db: Database,
    private readonly outbox: Outbox,
    private readonly limiter: RateLimiter,
    private readonly passwords: Passwords,
    private readonly sessions: SessionService,
  ) {}

  /**
   * Checks the password and opens a session. `replaces` is the cookie the browser already
   * had, whose session ends. Every refusal looks the same and costs one password check.
   */
  async signIn(
    input: SignInRequest,
    address: string,
    replaces: unknown,
  ): Promise<SignInResponse & { token: string }> {
    // When Redis is away this counts nothing, and the lock on the account still holds.
    await this.limiter.count(SIGN_IN_LIMIT, address);

    const found = await this.findAccount(input);
    const account = found?.account;
    const open = account?.status === 'active' && !isLocked(account);
    const right = await this.passwords.matches(
      (open && account.passwordHash) || null,
      input.password,
    );
    if (!found || !account || !open || !right) {
      if (account && open) {
        await this.db.unscoped.$transaction((tx) => this.recordFailure(tx, account));
      }
      throw invalidCredentials();
    }

    const previous = await this.sessions.find(replaces);
    const opened = await this.db.unscoped.$transaction(async (tx) => {
      // The password check took a while, and other sign-ins ran beside it. This write waits
      // for theirs and then looks again: the account may be locked by now, or its password
      // may have been changed. Either way what was checked is no longer good enough.
      const { count } = await tx.account.updateMany({
        where: {
          id: account.id,
          status: 'active',
          passwordHash: account.passwordHash,
          ...UNLOCKED(),
        },
        data: account.kind === 'patient' ? { failedAttempts: 0 } : { updatedAt: new Date() },
      });
      if (count === 0) return null;
      if (previous) await this.sessions.end(tx, previous.id);
      const { token, sessionId } = await this.sessions.open(tx, account, found.clinicGroupId);
      if (account.kind === 'patient') return { status: 'signed-in' as const, token };
      // Any earlier code stops working now. The worker makes the new one when it sends it, so
      // the outbox holds only IDs.
      const blank = { codeHash: null, codeExpiresAt: null, attemptsLeft: 0 };
      const { clinicGroupId, id: accountId } = account;
      await tx.mfaFactor.upsert({
        where: { clinicGroupId_accountId: { clinicGroupId, accountId } },
        create: { clinicGroupId, accountId, ...blank },
        update: blank,
      });
      await this.outbox.publish(account, tx, 'account.mfa-code-requested', {
        accountId,
        sessionId,
      });
      return { status: 'mfa-required' as const, token };
    });
    if (!opened) throw invalidCredentials();
    return opened;
  }

  /** The second step. The outcome is committed before it is reported, so a wrong try counts. */
  async verifyMfa(token: unknown, code: string): Promise<void> {
    const session = await this.sessions.find(token);
    if (!session) throw unauthenticated();
    if (!awaitsMfa(session)) return;
    const { account } = session;
    const where = { clinicGroupId: account.clinicGroupId, accountId: account.id };

    const outcome = await this.db.unscoped.$transaction(async (tx) => {
      // The account's row first, as everywhere in this module (see LOCK ORDER below). It also
      // makes two guesses at once wait for each other, so they cannot share one try.
      await tx.account.updateMany({ where: { id: account.id }, data: { updatedAt: new Date() } });
      const { count } = await tx.mfaFactor.updateMany({
        where: { ...where, attemptsLeft: { gt: 0 }, codeExpiresAt: { gt: new Date() } },
        data: { attemptsLeft: { decrement: 1 } },
      });
      const factor = await tx.mfaFactor.findUnique({ where: { clinicGroupId_accountId: where } });
      // The code has not been sent yet, so nobody can know it.
      if (!factor?.codeHash) return 'wrong';
      const current = await tx.account.findUniqueOrThrow({ where: { id: account.id } });
      const usable = count === 1 && !isLocked(current);
      if (usable && sameHash(factor.codeHash, hashCode(session.id, code))) {
        const mfaVerifiedAt = new Date();
        await tx.session.update({ where: { id: session.id }, data: { mfaVerifiedAt } });
        await tx.mfaFactor.updateMany({ where, data: { codeHash: null, attemptsLeft: 0 } });
        await tx.account.update({ where: { id: account.id }, data: { failedAttempts: 0 } });
        return 'right';
      }
      // A wrong code weighs as much as a wrong password. Otherwise someone who knows the
      // password could stop at four guesses and sign in again for four more, without end.
      const locked = usable && (await this.recordFailure(tx, account));
      if (usable && !locked && factor.attemptsLeft > 0) return 'wrong';
      await this.sessions.end(tx, session.id);
      return 'spent';
    });
    if (outcome !== 'right') throw unprocessable(`mfa-code-${outcome}`);
  }

  /** Ends the session the cookie names, whichever step it had reached. */
  async signOut(token: unknown): Promise<void> {
    const session = await this.sessions.find(token);
    if (session) await this.sessions.end(this.db.unscoped, session.id);
  }

  async me(token: unknown): Promise<Me> {
    const session = await this.sessions.find(token);
    if (!session) throw unauthenticated();
    if (awaitsMfa(session)) throw mfaRequired();
    const { account, clinicGroupId } = session;
    const scoped = this.db.for(session);
    const { id, slug, name } = await scoped.clinicGroup.findUniqueOrThrow({
      where: { id: clinicGroupId },
    });
    const { displayName, clinics, subject } = await this.profileOf(session);
    return {
      accountId: account.id,
      kind: account.kind,
      displayName,
      group: { id, slug, name },
      clinics: clinics.sort((a, b) => a.name.localeCompare(b.name)),
      permissions: PERMISSIONS.filter((permission) => canAnywhere(subject, permission)),
    };
  }

  private async profileOf(
    session: LiveSession,
  ): Promise<Pick<Me, 'displayName' | 'clinics'> & { subject: Subject }> {
    const { account } = session;
    if (account.kind === 'patient') {
      return { displayName: account.email, clinics: [], subject: { kind: 'patient' } };
    }
    if (account.kind === 'operator') {
      const clinics = await this.db.for(session).clinic.findMany({ where: { status: 'active' } });
      return {
        displayName: account.email,
        clinics: clinics.map(({ id, name, timeZone }) => ({ id, name, timeZone, roles: [] })),
        subject: { kind: 'operator' },
      };
    }
    const staff = await this.sessions.staffOf(account);
    if (!staff) throw unauthenticated();
    const clinicRoles = staff.clinics.flatMap(({ id, roles }) =>
      roles.map((role) => ({ clinicId: id, role })),
    );
    return { ...staff, subject: { kind: 'staff', clinicRoles } };
  }

  /**
   * The account that this address names in this group, for this app. An operator signs in to
   * the group they want to work in, with the account they hold in the operations group.
   */
  private async findAccount({ group, email, app }: SignInRequest) {
    const { clinicGroup, account } = this.db.unscoped;
    const groups = await clinicGroup.findMany({
      where: { slug: { in: [group, OPERATIONS_GROUP] } },
    });
    const target = groups.find(({ slug }) => slug === group);
    const operations = groups.find(({ slug }) => slug === OPERATIONS_GROUP);
    const accounts = await account.findMany({
      where: { email, clinicGroupId: { in: groups.map(({ id }) => id) } },
    });
    if (!target) return null;
    const wanted = app === 'portal' ? 'patient' : 'staff';
    const found =
      accounts.find((a) => a.clinicGroupId === target.id && a.kind === wanted) ??
      accounts.find(
        (a) => app === 'staff' && a.clinicGroupId === operations?.id && a.kind === 'operator',
      );
    return found ? { account: found, clinicGroupId: target.id } : null;
  }

  /**
   * Counts a failure, and locks the account at the fifth. Returns whether it is locked now.
   * The first write takes the row lock, so failures that arrive together are counted one by
   * one, and those that arrive after the lock change nothing.
   */
  private async recordFailure(tx: Db, account: Account): Promise<boolean> {
    const counted = await tx.account.updateMany({
      where: { id: account.id, ...UNLOCKED() },
      data: { failedAttempts: { increment: 1 } },
    });
    if (counted.count === 0) return true;
    const { failedAttempts } = await tx.account.findUniqueOrThrow({ where: { id: account.id } });
    if (failedAttempts < MAX_FAILURES) return false;
    await tx.account.update({
      where: { id: account.id },
      data: { failedAttempts: 0, lockedUntil: new Date(Date.now() + LOCK_MS) },
    });
    await this.outbox.publish(account, tx, 'account.locked', { accountId: account.id });
    return true;
  }
}

const isLocked = ({ lockedUntil }: Account) => !!lockedUntil && lockedUntil > new Date();
/** The same, as a filter. */
const UNLOCKED = () => ({ OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }] });
