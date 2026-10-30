import { Injectable } from '@nestjs/common';
import { SESSION_COOKIE } from '@wardline/contracts';
import type { Account, Db, Session } from '@wardline/db';
import type { ClinicRole, StaffRole } from '@wardline/permissions';
import { localDateAt } from '@wardline/time';
import { Authenticator, type AuthenticatedRequest } from '../../platform/access';
import type { Actor, TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { ProblemError } from '../../platform/problem';
import { hashToken, newToken } from './secrets';

const MINUTE = 60_000;
/** ADR 7. Shared computers are the reason staff get the shorter one. */
const IDLE_MS = { staff: 15 * MINUTE, operator: 15 * MINUTE, patient: 30 * MINUTE };
const LIFETIME_MS = 12 * 60 * MINUTE;
/** `last_seen_at` is written at most this often, so a busy screen is not a write per request. */
const TOUCH_MS = MINUTE;

export type LiveSession = Session & { account: Account };

export interface ClinicWithRoles {
  id: string;
  name: string;
  timeZone: string;
  roles: StaffRole[];
}

export interface StaffProfile {
  staffMemberId: string;
  displayName: string;
  clinics: ClinicWithRoles[];
}

export const mfaRequired = () => new ProblemError(403, 'mfa-required');

/** Staff and operators have a second step. Until it is done the session opens nothing. */
export const awaitsMfa = ({ account, mfaVerifiedAt }: LiveSession) =>
  account.kind !== 'patient' && !mfaVerifiedAt;

@Injectable()
export class SessionService {
  constructor(private readonly db: Database) {}

  /** Opens a session. The token goes in the cookie and cannot be read back later. */
  async open(
    tx: Db,
    account: Account,
    clinicGroupId: string,
  ): Promise<{ token: string; sessionId: string }> {
    const token = newToken();
    const { id } = await tx.session.create({
      data: {
        clinicGroupId,
        accountId: account.id,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + LIFETIME_MS),
      },
    });
    return { token, sessionId: id };
  }

  /**
   * The session a cookie names, if it can still be used. Counts as activity, unless the call
   * is one that an open app makes by itself: that finds the session and leaves its idle time
   * running, so an unattended screen still signs out.
   */
  async find(
    token: unknown,
    now = new Date(),
    { activity = true } = {},
  ): Promise<LiveSession | null> {
    if (typeof token !== 'string' || token === '') return null;
    // Before sign-in there is no clinic group to scope to.
    const sessions = this.db.unscoped.session;
    const session = await sessions.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { account: true },
    });
    if (!session || session.revokedAt || session.expiresAt <= now) return null;
    if (session.account.status !== 'active') return null;
    const idle = now.getTime() - session.lastSeenAt.getTime();
    if (idle > IDLE_MS[session.account.kind]) return null;
    if (activity && idle > TOUCH_MS) {
      await sessions.update({ where: { id: session.id }, data: { lastSeenAt: now } });
    }
    return session;
  }

  async end(tx: Db, sessionId: string): Promise<void> {
    await tx.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Ends every session of an account. Returns how many were open. */
  async endAll(tx: Db, accountId: string): Promise<number> {
    const { count } = await tx.session.updateMany({
      where: { accountId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return count;
  }

  /** A staff account's profile and the clinics where it holds a role today. */
  async staffOf(account: Account, now = new Date()): Promise<StaffProfile | null> {
    const staff = await this.db.for(account).staffMember.findUnique({
      where: {
        clinicGroupId_accountId: { clinicGroupId: account.clinicGroupId, accountId: account.id },
      },
      include: {
        assignments: { include: { clinic: true }, orderBy: [{ clinicId: 'asc' }, { role: 'asc' }] },
      },
    });
    if (!staff || staff.status !== 'active') return null;
    const clinics = new Map<string, ClinicWithRoles>();
    const day = (date: Date) => date.toISOString().slice(0, 10);
    for (const { clinic, role, startsOn, endsOn } of staff.assignments) {
      // "Today" is the clinic's own date, so a role that ends on Friday lasts all of Friday there.
      const today = localDateAt(now, clinic.timeZone);
      if (clinic.status !== 'active' || day(startsOn) > today) continue;
      if (endsOn && day(endsOn) < today) continue;
      const { id, name, timeZone } = clinic;
      const entry = clinics.get(id) ?? { id, name, timeZone, roles: [] };
      entry.roles.push(role);
      clinics.set(id, entry);
    }
    const { id: staffMemberId, displayName } = staff;
    return { staffMemberId, displayName, clinics: [...clinics.values()] };
  }

  async actorOf({ account }: LiveSession): Promise<Actor | null> {
    const accountId = account.id;
    switch (account.kind) {
      case 'operator':
        return { kind: 'operator', accountId };
      case 'patient':
        // An account is linked to a patient record by `patients.account_id`, which arrives with
        // the patient register. Until then a portal session can sign in and out, nothing else.
        return null;
      case 'staff': {
        const staff = await this.staffOf(account);
        if (!staff) return null;
        const clinicRoles: ClinicRole[] = staff.clinics.flatMap(({ id, roles }) =>
          roles.map((role) => ({ clinicId: id, role })),
        );
        const { staffMemberId, displayName } = staff;
        return { kind: 'staff', accountId, staffMemberId, displayName, clinicRoles };
      }
    }
  }
}

/** Turns the session cookie into a TenantContext. Roles are read again on every request. */
@Injectable()
export class SessionAuthenticator extends Authenticator {
  constructor(private readonly sessions: SessionService) {
    super();
  }

  async authenticate(
    request: AuthenticatedRequest,
    background = false,
  ): Promise<TenantContext | null> {
    const session = await this.sessions.find(request.cookies?.[SESSION_COOKIE], new Date(), {
      activity: !background,
    });
    if (!session) return null;
    if (awaitsMfa(session)) throw mfaRequired();
    const actor = await this.sessions.actorOf(session);
    if (!actor) return null;
    return {
      clinicGroupId: session.clinicGroupId,
      actor,
      sessionId: session.id,
      requestId: request.id,
    };
  }
}
