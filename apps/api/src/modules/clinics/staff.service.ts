import { Injectable } from '@nestjs/common';
import {
  STAFF_ROLES,
  type Page,
  type StaffAssignmentsUpdate,
  type StaffInvite,
  type StaffListQuery,
  type StaffMember,
} from '@wardline/contracts';
import type { Db, Prisma } from '@wardline/db';
import { addDays, localDateAt, type LocalDate } from '@wardline/time';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { conflict, forbidden, notFound, unprocessable } from '../../platform/problem';
import { isUniqueViolation, reaches, reachOf, recordingRefusals, Refused } from './refusal';

const withRoles = {
  account: { select: { email: true } },
  assignments: true,
} satisfies Prisma.StaffMemberInclude;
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

const STAFF = 'staff-member';

/** What the audit log says about a change to someone's roles, or a refused attempt at one. */
const managing = (resourceId?: string, clinicId?: string): Refused['entry'] => ({
  action: 'staff:manage',
  resourceType: STAFF,
  resourceId,
  clinicId,
});

@Injectable()
export class StaffService {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
    private readonly outbox: Outbox,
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
    return toPage(
      rows.map((row) => this.view(ctx, row, clinics)),
      query.limit,
      (member) => [member.displayName, member.id],
    );
  }

  /**
   * Creates a person with roles at clinics the caller runs. Their account cannot sign in until
   * a password is set for it.
   */
  async invite(ctx: TenantContext, input: StaffInvite): Promise<StaffMember> {
    const { clinicGroupId } = ctx;
    try {
      return await recordingRefusals(ctx, this.db, this.audit, () =>
        this.db.transaction(ctx, async (tx) => {
          const clinics = await this.clinicsOf(tx);
          const clinicIds = input.assignments.map(({ clinicId }) => clinicId);
          this.requireClinics(ctx, clinics, clinicIds);
          if (clinicIds.some((id) => clinics.get(id)?.status !== 'active')) {
            throw unprocessable('clinic-closed');
          }
          const taken = await tx.account.findFirst({
            where: { email: input.email },
            select: { id: true },
          });
          if (taken) throw conflict('email-taken');

          const account = await tx.account.create({
            data: { clinicGroupId, kind: 'staff', status: 'invited', email: input.email },
          });
          const member = await tx.staffMember.create({
            data: {
              clinicGroupId,
              accountId: account.id,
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
          await this.rolesChanged(ctx, tx, member.id, clinicIds);
          return this.view(ctx, await this.load(tx, member.id), clinics);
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
        const member = await this.lock(tx, staffMemberId);
        this.refuseSelf(ctx, member.id);
        const named = input.assignments.map(({ clinicId }) => clinicId);
        this.requireClinics(ctx, clinics, named, member.id);
        if (member.status === 'left') throw conflict('staff-left');

        const changed: string[] = [];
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
          if (ending.length + granting.length > 0) changed.push(clinicId);
        }
        await this.rolesChanged(ctx, tx, member.id, changed);
        return this.view(ctx, await this.load(tx, member.id), clinics);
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
        const member = await this.lock(tx, staffMemberId);
        this.refuseSelf(ctx, member.id);
        // Asking twice is not an error. The second request finds nothing left to do.
        if (member.status === 'left') return;

        const open = member.assignments.filter((row) => {
          const clinic = clinics.get(row.clinicId);
          return clinic && isOpen(row, clinic);
        });
        const reach = reachOf(ctx, 'staff:manage');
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
          await this.outbox.publish(ctx, tx, 'staff.assignment-changed', {
            staffMemberId: member.id,
            clinicId,
          });
        }
        await tx.staffMember.update({ where: { id: member.id }, data: { status: 'left' } });
        await tx.account.update({ where: { id: member.accountId }, data: { status: 'disabled' } });
        await this.endSessions(tx, member.accountId);
        await this.audit.record(ctx, tx, managing(member.id));
      }),
    );
  }

  /**
   * Takes the person's row for the rest of the transaction. Changes to one person's roles then
   * wait for each other, so what is checked here is still true when the change is saved.
   */
  private async lock(tx: Db, id: string): Promise<StaffRow> {
    const { count } = await tx.staffMember.updateMany({
      where: { id },
      data: { updatedAt: new Date() },
    });
    if (count === 0) throw notFound(STAFF);
    return this.load(tx, id);
  }

  private load(tx: Db, id: string): Promise<StaffRow> {
    return tx.staffMember.findUniqueOrThrow({ where: { id }, include: withRoles });
  }

  private async clinicsOf(db: Db): Promise<Clinics> {
    const now = new Date();
    const rows = await db.clinic.findMany({ select: { id: true, timeZone: true, status: true } });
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
    ctx: TenantContext,
    clinics: Clinics,
    clinicIds: readonly string[],
    staffMemberId?: string,
  ) {
    // A clinic in another group looks the same as one that does not exist.
    if (clinicIds.some((id) => !clinics.has(id))) throw notFound('clinic');
    const reach = reachOf(ctx, 'staff:manage');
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

  private async endSessions(tx: Db, accountId: string) {
    await tx.session.updateMany({
      where: { accountId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async rolesChanged(
    ctx: TenantContext,
    tx: Db,
    staffMemberId: string,
    clinicIds: readonly string[],
  ) {
    for (const clinicId of clinicIds) {
      await this.outbox.publish(ctx, tx, 'staff.assignment-changed', { staffMemberId, clinicId });
      await this.audit.record(ctx, tx, managing(staffMemberId, clinicId));
    }
  }

  /** The person as this caller may see them: roles at clinics in reach, and nothing else. */
  private view(ctx: TenantContext, row: StaffRow, clinics: Clinics): StaffMember {
    const read = reachOf(ctx, 'staff:read');
    const manage = reachOf(ctx, 'staff:manage');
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
    const manages = manage.group || assignments.some((held) => reaches(manage, held.clinicId));
    return {
      id: row.id,
      givenName: row.givenName,
      familyName: row.familyName,
      displayName: row.displayName,
      status: row.status,
      ...(manages && { email: row.account.email }),
      assignments: assignments.map(({ clinicId, role, startsOn, endsOn }) => ({
        clinicId,
        role,
        startsOn: fromColumn(startsOn),
        endsOn: endsOn && fromColumn(endsOn),
      })),
    };
  }
}

/** A role that has not ended. It may have a last day in the future, or not have begun. */
function isOpen(row: Pick<AssignmentRow, 'endsOn'>, clinic: ClinicFacts): boolean {
  return row.endsOn === null || fromColumn(row.endsOn) >= clinic.today;
}

/** The same test as `isOpen`, as a filter for the database. */
function openAt(clinicId: string, clinic: ClinicFacts): Prisma.StaffAssignmentWhereInput {
  return { clinicId, OR: [{ endsOn: null }, { endsOn: { gte: toColumn(clinic.today) } }] };
}
