import { Injectable } from '@nestjs/common';
import type {
  Page,
  StaffAssignmentsUpdate,
  StaffInvite,
  StaffListQuery,
  StaffMember,
} from '@wardline/contracts';
import type { Db, Prisma } from '@wardline/db';
import { grantFor, STAFF_ROLES, type ClinicRole, type Grant } from '@wardline/permissions';
import { addDays, localDateAt, type LocalDate } from '@wardline/time';
import { AuditService, type AuditDetails } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { conflict, forbidden, notFound, unprocessable } from '../../platform/problem';
import { IdentityService } from '../identity';
import { isUniqueViolation, reaches, reachOf, recordingRefusals, Refused } from './refusal';

const withRoles = { assignments: true } satisfies Prisma.StaffMemberInclude;
type StaffRow = Prisma.StaffMemberGetPayload<{ include: typeof withRoles }>;
type AssignmentRow = StaffRow['assignments'][number];

/** What the rules need to know about a clinic. `today` is the date on its own calendar. */
interface ClinicFacts {
  status: 'active' | 'closed';
  today: LocalDate;
}
type Clinics = ReadonlyMap<string, ClinicFacts>;

// Prisma reads and writes a `date` column as midnight UTC on that date.
const toColumn = (date: LocalDate) => new Date(`${date}T00:00:00Z`);
const fromColumn = (date: Date): LocalDate => date.toISOString().slice(0, 10);

/** A role someone holds at a clinic. The dates are on that clinic's calendar, both included. */
export interface HeldRole {
  clinicId: string;
  role: AssignmentRow['role'];
  startsOn: LocalDate;
  /** Empty while the role is open-ended. */
  endsOn: LocalDate | null;
}

const toHeldRole = ({ clinicId, role, startsOn, endsOn }: AssignmentRow): HeldRole => ({
  clinicId,
  role,
  startsOn: fromColumn(startsOn),
  endsOn: endsOn && fromColumn(endsOn),
});

const STAFF = 'staff-member';

/** What the audit log says about a change to someone's roles, or a refused attempt at one. */
const managing = (resourceId?: string, clinicId?: string): Refused['entry'] => ({
  action: 'staff:manage',
  resourceType: STAFF,
  resourceId,
  clinicId,
});

/** One role, given or taken at one clinic. The audit log gets an entry for each. */
interface RoleChange {
  change: 'given' | 'taken';
  role: AssignmentRow['role'];
  clinicId: string;
}

const taken = (rows: readonly AssignmentRow[]): RoleChange[] =>
  rows.map(({ role, clinicId }) => ({ change: 'taken', role, clinicId }));

@Injectable()
export class StaffService {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
    private readonly outbox: Outbox,
    private readonly identity: IdentityService,
  ) {}

  /**
   * The people who work at one clinic, or at every clinic the caller may see. Someone with the
   * whole group in reach, and no clinic named, also gets people who hold no role or have left.
   */
  async list(ctx: TenantContext, query: StaffListQuery): Promise<Page<StaffMember>> {
    const db = this.db.for(ctx);
    const clinics = await this.clinicsOf(db);
    const reach = reachOf(ctx, 'staff:read');
    const { clinicId } = query;
    if (clinicId) {
      if (!clinics.has(clinicId)) throw notFound('clinic');
      if (!reaches(reach, clinicId)) {
        const entry = { action: 'staff:read', resourceType: STAFF, clinicId } as const;
        await this.audit.record(ctx, db, { ...entry, outcome: 'denied' });
        throw forbidden();
      }
    }

    const filters: Prisma.StaffMemberWhereInput[] = [];
    const visible = clinicId ? [clinicId] : reach.group ? null : reach.clinicIds;
    if (visible) {
      const open = visible.flatMap((id) => {
        const clinic = clinics.get(id);
        return clinic ? [openAt(id, clinic)] : [];
      });
      // An empty OR matches nobody, which is right for someone with no clinic.
      filters.push({ assignments: { some: { OR: open } } });
    }
    if (query.cursor) {
      const [name = '', id = ''] = decodeCursor(query.cursor, 2);
      filters.push({ OR: [{ displayName: { gt: name } }, { displayName: name, id: { gt: id } }] });
    }
    const rows = await db.staffMember.findMany({
      where: { AND: filters },
      include: withRoles,
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
      take: query.limit + 1,
    });
    return toPage(await this.present(ctx, db, rows, clinics), query.limit, (member) => [
      member.displayName,
      member.id,
    ]);
  }

  /**
   * Creates a person with roles at clinics the caller runs. Identity opens their account and
   * emails them a link for choosing a password.
   */
  async invite(ctx: TenantContext, input: StaffInvite): Promise<StaffMember> {
    const { clinicGroupId } = ctx;
    try {
      return await recordingRefusals(ctx, this.db, this.audit, () =>
        this.db.transaction(ctx, async (tx) => {
          const clinics = await this.clinicsOf(tx);
          const clinicIds = input.assignments.map(({ clinicId }) => clinicId);
          const manage = await this.reachNow(ctx, tx, clinics);
          this.requireClinics(clinics, manage, clinicIds);
          if (clinicIds.some((id) => clinics.get(id)?.status !== 'active')) {
            throw unprocessable('clinic-closed');
          }
          const accountId = await this.identity.openStaffAccount(ctx, tx, input.email);
          if (!accountId) throw conflict('email-taken');
          const member = await tx.staffMember.create({
            data: {
              clinicGroupId,
              accountId,
              givenName: input.givenName,
              familyName: input.familyName,
              displayName: input.displayName ?? `${input.givenName} ${input.familyName}`,
            },
          });
          await tx.staffAssignment.createMany({
            data: input.assignments.flatMap(({ clinicId, roles }) =>
              [...new Set(roles)].map((role) => ({
                clinicGroupId,
                staffMemberId: member.id,
                clinicId,
                role,
                startsOn: toColumn(clinics.get(clinicId)!.today),
              })),
            ),
          });
          await this.changed(ctx, tx, member.id, { change: 'invited' });
          await this.rolesChanged(
            ctx,
            tx,
            member.id,
            input.assignments.flatMap(({ clinicId, roles }) =>
              [...new Set(roles)].map((role) => ({ change: 'given' as const, role, clinicId })),
            ),
          );
          await this.identity.sendPasswordLink(ctx, tx, accountId);
          return this.presentOne(ctx, tx, await this.load(tx, member.id), clinics);
        }),
      );
    } catch (error) {
      // Two invitations for one address at the same moment: the second one loses here.
      if (isUniqueViolation(error)) throw conflict('email-taken');
      throw error;
    }
  }

  /**
   * Replaces a person's roles at each clinic named, and leaves their other clinics alone. The
   * caller must run every clinic named, and nobody does this to themselves.
   */
  async setAssignments(
    ctx: TenantContext,
    staffMemberId: string,
    input: StaffAssignmentsUpdate,
  ): Promise<StaffMember> {
    const { clinicGroupId } = ctx;
    return recordingRefusals(ctx, this.db, this.audit, () =>
      this.db.transaction(ctx, async (tx) => {
        const clinics = await this.clinicsOf(tx);
        const member = await this.lock(ctx, tx, staffMemberId);
        this.refuseSelf(ctx, member.id);
        const named = input.assignments.map(({ clinicId }) => clinicId);
        const manage = await this.reachNow(ctx, tx, clinics, true);
        this.requireClinics(clinics, manage, named, member.id);
        if (member.status === 'left') throw conflict('staff-left');

        const changes: RoleChange[] = [];
        for (const { clinicId, roles } of input.assignments) {
          const clinic = clinics.get(clinicId)!;
          const wanted = new Set(roles);
          const rows = member.assignments.filter((row) => row.clinicId === clinicId);
          const open = rows.filter((row) => isOpen(row, clinic));
          const ending = open.filter((row) => !wanted.has(row.role));
          const granting = [...wanted].filter((role) => !open.some((row) => row.role === role));
          if (granting.length > 0 && clinic.status !== 'active') {
            throw unprocessable('clinic-closed');
          }

          await this.end(tx, clinic, ending);
          for (const role of granting) {
            // The table keeps one row per person, clinic and role, so a role that ended and
            // comes back reopens its row.
            const ended = rows.find((row) => row.role === role);
            const startsOn = toColumn(clinic.today);
            if (ended) {
              await tx.staffAssignment.update({
                where: { id: ended.id },
                data: { startsOn, endsOn: null },
              });
            } else {
              await tx.staffAssignment.create({
                data: { clinicGroupId, staffMemberId: member.id, clinicId, role, startsOn },
              });
            }
          }
          changes.push(...taken(ending));
          changes.push(...granting.map((role) => ({ change: 'given' as const, role, clinicId })));
        }
        await this.rolesChanged(ctx, tx, member.id, changes);
        return this.presentOne(ctx, tx, await this.load(tx, member.id), clinics);
      }),
    );
  }

  /**
   * Ends every role the person holds, closes their account and signs them out, all at once.
   * A clinic admin may do this only to someone whose roles are all at clinics they run.
   */
  async leave(ctx: TenantContext, staffMemberId: string): Promise<void> {
    await recordingRefusals(ctx, this.db, this.audit, () =>
      this.db.transaction(ctx, async (tx) => {
        const clinics = await this.clinicsOf(tx);
        const member = await this.lock(ctx, tx, staffMemberId);
        this.refuseSelf(ctx, member.id);
        const reach = await this.reachNow(ctx, tx, clinics, true);
        if (member.status === 'left') {
          // Asking twice is not an error for someone who could have done it the first time.
          // Someone who has left holds no role, so the rest are refused like below.
          if (reach.group) return;
          throw new Refused(managing(member.id));
        }

        const open = member.assignments.filter((row) => {
          const clinic = clinics.get(row.clinicId);
          return clinic && isOpen(row, clinic);
        });
        if (!reach.group) {
          const elsewhere = open.find((row) => !reaches(reach, row.clinicId));
          if (elsewhere) {
            throw new Refused(managing(member.id, elsewhere.clinicId), 'works-elsewhere');
          }
          // Someone with no role is not at any clinic this admin runs.
          if (open.length === 0) throw new Refused(managing(member.id));
        }

        const clinicIds = [...new Set(open.map((row) => row.clinicId))];
        for (const clinicId of clinicIds) {
          const rows = open.filter((row) => row.clinicId === clinicId);
          await this.end(tx, clinics.get(clinicId)!, rows);
        }
        await this.rolesChanged(ctx, tx, member.id, taken(open));
        await tx.staffMember.update({ where: { id: member.id }, data: { status: 'left' } });
        await this.identity.closeAccount(ctx, tx, member.accountId);
        await this.changed(ctx, tx, member.id, { change: 'left' });
      }),
    );
  }

  // The three reads below are for other modules, which may not read these tables themselves.
  // Each takes the caller's client, so that it can run inside their transaction, answers
  // inside the caller's clinic group whatever client that is, and leaves it to the caller to
  // decide who may see the answer.

  /** The names people are shown by, by staff member ID. People who have left are included. */
  async namesOf(
    ctx: TenantContext,
    db: Db,
    staffMemberIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (staffMemberIds.length === 0) return new Map();
    const rows = await db.staffMember.findMany({
      where: { clinicGroupId: ctx.clinicGroupId, id: { in: [...staffMemberIds] } },
      select: { id: true, displayName: true },
    });
    return new Map(rows.map(({ id, displayName }) => [id, displayName]));
  }

  /**
   * The same names by account ID, for callers that kept the account of whoever did something,
   * such as the history of a patient record. People who have left are included. An account
   * that is not staff of the caller's clinic group is not in the answer. One query.
   */
  async namesByAccount(
    ctx: TenantContext,
    db: Db,
    accountIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (accountIds.length === 0) return new Map();
    const rows = await db.staffMember.findMany({
      // The group is named, because a job may pass a client that sees every group.
      where: { clinicGroupId: ctx.clinicGroupId, accountId: { in: [...new Set(accountIds)] } },
      select: { accountId: true, displayName: true },
    });
    return new Map(rows.map(({ accountId, displayName }) => [accountId, displayName]));
  }

  /**
   * Every role that active staff hold, held or will hold at one clinic, by staff member ID,
   * for all of them or for the ones named. Someone who has left is not in the answer.
   */
  async rolesAt(
    ctx: TenantContext,
    db: Db,
    clinicId: string,
    staffMemberIds?: readonly string[],
  ): Promise<Map<string, HeldRole[]>> {
    const rows = await db.staffAssignment.findMany({
      where: {
        clinicGroupId: ctx.clinicGroupId,
        clinicId,
        staffMember: { status: 'active' },
        ...(staffMemberIds && { staffMemberId: { in: [...staffMemberIds] } }),
      },
      orderBy: [{ startsOn: 'asc' }, { id: 'asc' }],
    });
    const held = new Map<string, HeldRole[]>();
    for (const row of rows) {
      held.set(row.staffMemberId, [...(held.get(row.staffMemberId) ?? []), toHeldRole(row)]);
    }
    return held;
  }

  /**
   * An active staff member with the roles that have not ended, each read on its own clinic's
   * calendar. A role may not have begun yet. Answers null for someone unknown or who has left.
   */
  async openRolesOf(
    ctx: TenantContext,
    db: Db,
    staffMemberId: string,
  ): Promise<{ displayName: string; roles: HeldRole[] } | null> {
    const row = await db.staffMember.findFirst({
      where: { clinicGroupId: ctx.clinicGroupId, id: staffMemberId, status: 'active' },
      include: withRoles,
    });
    if (!row) return null;
    const clinics = await this.clinicsOf(db);
    const roles = row.assignments.filter((held) => {
      const clinic = clinics.get(held.clinicId);
      return clinic !== undefined && isOpen(held, clinic);
    });
    return { displayName: row.displayName, roles: roles.map(toHeldRole) };
  }

  /**
   * The accounts of the people who hold one of these roles today, at one clinic or, without
   * `clinicId`, at any clinic of the caller's group. For a domain that has to tell them
   * something. The same test as sign-in: the role has begun and not ended, the clinic is open
   * and the person has not left. It checks no access, because the answer is used and not shown.
   */
  async accountsHolding(
    ctx: TenantContext,
    db: Db,
    roles: readonly ClinicRole['role'][],
    clinicId?: string,
  ): Promise<string[]> {
    if (roles.length === 0) return [];
    // The group is named here and not left to `db`, which a job may have opened for every group.
    const { clinicGroupId } = ctx;
    const clinics = await this.clinicsOf(db, clinicGroupId);
    const rows = await db.staffAssignment.findMany({
      where: {
        clinicGroupId,
        ...(clinicId && { clinicId }),
        role: { in: [...roles] },
        staffMember: { status: 'active' },
      },
      include: { staffMember: { select: { accountId: true } } },
    });
    const holding = rows.filter((row) => inForce(row, clinics.get(row.clinicId)));
    return [...new Set(holding.map((row) => row.staffMember.accountId))];
  }

  /**
   * Takes the rows of the person being changed and of the caller for the rest of the
   * transaction, always in the order of their IDs, so two admins who change each other wait
   * instead of blocking each other for good. Changes that involve one person then run one
   * after the other, and what is checked here is still true when the change is saved.
   */
  private async lock(ctx: TenantContext, tx: Db, id: string): Promise<StaffRow> {
    const callerId = ctx.actor.kind === 'staff' ? ctx.actor.staffMemberId : id;
    for (const each of [...new Set([id, callerId])].sort()) await this.take(tx, each);
    const member = await tx.staffMember.findUnique({ where: { id }, include: withRoles });
    if (!member) throw notFound(STAFF);
    return member;
  }

  private async take(tx: Db, id: string) {
    await tx.staffMember.updateMany({ where: { id }, data: { updatedAt: new Date() } });
  }

  /**
   * Where the caller manages staff now, read from the database inside the transaction. The
   * roles in `ctx` were read before it began, and another admin may have ended them since.
   * Pass `taken` when `lock` has already taken the caller's row.
   */
  private async reachNow(
    ctx: TenantContext,
    tx: Db,
    clinics: Clinics,
    taken = false,
  ): Promise<Grant> {
    if (ctx.actor.kind !== 'staff') return reachOf(ctx, 'staff:manage');
    const id = ctx.actor.staffMemberId;
    if (!taken) await this.take(tx, id);
    const caller = await tx.staffMember.findUnique({ where: { id }, include: withRoles });
    const clinicRoles: ClinicRole[] =
      caller?.status === 'active'
        ? caller.assignments
            .filter((row) => inForce(row, clinics.get(row.clinicId)))
            .map(({ clinicId, role }) => ({ clinicId, role }))
        : [];
    return grantFor({ kind: 'staff', clinicRoles }, 'staff:manage');
  }

  private load(tx: Db, id: string): Promise<StaffRow> {
    return tx.staffMember.findUniqueOrThrow({ where: { id }, include: withRoles });
  }

  private async clinicsOf(db: Db, clinicGroupId?: string): Promise<Clinics> {
    const now = new Date();
    const rows = await db.clinic.findMany({
      where: clinicGroupId ? { clinicGroupId } : {},
      select: { id: true, timeZone: true, status: true },
    });
    return new Map(
      rows.map(({ id, timeZone, status }) => [id, { status, today: localDateAt(now, timeZone) }]),
    );
  }

  /** Nobody changes their own roles, whatever roles they hold. */
  private refuseSelf(ctx: TenantContext, staffMemberId: string) {
    if (ctx.actor.kind !== 'staff' || ctx.actor.staffMemberId !== staffMemberId) return;
    throw new Refused(managing(staffMemberId), 'own-roles');
  }

  /** Every clinic must exist in the group, and be one where the caller manages staff. */
  private requireClinics(
    clinics: Clinics,
    reach: Grant,
    clinicIds: readonly string[],
    staffMemberId?: string,
  ) {
    // A clinic in another group looks the same as one that does not exist.
    if (clinicIds.some((id) => !clinics.has(id))) throw notFound('clinic');
    const clinicId = clinicIds.find((id) => !reaches(reach, id));
    if (clinicId) throw new Refused(managing(staffMemberId, clinicId));
  }

  /**
   * Yesterday at the clinic becomes the last day the roles applied, which ends them now. For a
   * role that began today that is the day before it began, so it applied on no day at all.
   */
  private async end(tx: Db, clinic: ClinicFacts, rows: readonly AssignmentRow[]) {
    if (rows.length === 0) return;
    await tx.staffAssignment.updateMany({
      where: { id: { in: rows.map((row) => row.id) } },
      data: { endsOn: toColumn(addDays(clinic.today, -1)) },
    });
  }

  /** Tells each clinic's listeners once, and the audit log once for every role. */
  private async rolesChanged(
    ctx: TenantContext,
    tx: Db,
    staffMemberId: string,
    changes: readonly RoleChange[],
  ) {
    for (const clinicId of new Set(changes.map((change) => change.clinicId))) {
      await this.outbox.publish(ctx, tx, 'staff.assignment-changed', { staffMemberId, clinicId });
    }
    for (const change of changes) await this.changed(ctx, tx, staffMemberId, change);
  }

  /** The audit entry for a change that was made, with what the change was. */
  private async changed(
    ctx: TenantContext,
    tx: Db,
    staffMemberId: string,
    detail: AuditDetails['staff:manage'],
  ) {
    await this.audit.record(ctx, tx, {
      action: 'staff:manage',
      resourceType: STAFF,
      resourceId: staffMemberId,
      ...('clinicId' in detail && { clinicId: detail.clinicId }),
      detail,
    });
  }

  /** People as this caller may see them: roles at clinics in reach, and nothing else. */
  private async present(
    ctx: TenantContext,
    db: Db,
    rows: readonly StaffRow[],
    clinics: Clinics,
  ): Promise<StaffMember[]> {
    const read = reachOf(ctx, 'staff:read');
    const manage = reachOf(ctx, 'staff:manage');
    const seen = rows.map((row) => {
      const assignments = row.assignments
        .filter((held) => {
          const clinic = clinics.get(held.clinicId);
          return clinic && isOpen(held, clinic) && reaches(read, held.clinicId);
        })
        .sort(
          (a, b) =>
            a.clinicId.localeCompare(b.clinicId) ||
            STAFF_ROLES.indexOf(a.role) - STAFF_ROLES.indexOf(b.role),
        );
      // The address is what the person signs in with, so only those who manage them see it.
      const managed = manage.group || assignments.some((held) => reaches(manage, held.clinicId));
      return { row, assignments, managed };
    });
    const emails = await this.identity.emailsOf(
      ctx,
      db,
      seen.filter(({ managed }) => managed).map(({ row }) => row.accountId),
    );
    return seen.map(({ row, assignments }) => {
      const email = emails.get(row.accountId);
      return {
        id: row.id,
        givenName: row.givenName,
        familyName: row.familyName,
        displayName: row.displayName,
        status: row.status,
        ...(email !== undefined && { email }),
        assignments: assignments.map(({ clinicId, role, startsOn, endsOn }) => ({
          clinicId,
          role,
          startsOn: fromColumn(startsOn),
          endsOn: endsOn && fromColumn(endsOn),
        })),
      };
    });
  }

  private async presentOne(
    ctx: TenantContext,
    db: Db,
    row: StaffRow,
    clinics: Clinics,
  ): Promise<StaffMember> {
    const [member] = await this.present(ctx, db, [row], clinics);
    return member!;
  }
}

/** A role that has not ended. It may have a last day in the future, or not have begun. */
function isOpen(row: Pick<AssignmentRow, 'endsOn'>, clinic: ClinicFacts): boolean {
  return row.endsOn === null || fromColumn(row.endsOn) >= clinic.today;
}

/**
 * A role that counts today: begun, not ended, at a clinic that is open. Sign-in applies the
 * same test when it reads a person's roles.
 */
function inForce(row: AssignmentRow, clinic: ClinicFacts | undefined): boolean {
  if (!clinic || clinic.status !== 'active') return false;
  return fromColumn(row.startsOn) <= clinic.today && isOpen(row, clinic);
}

/** The same test as `isOpen`, as a filter for the database. */
function openAt(clinicId: string, clinic: ClinicFacts): Prisma.StaffAssignmentWhereInput {
  return { clinicId, OR: [{ endsOn: null }, { endsOn: { gte: toColumn(clinic.today) } }] };
}
