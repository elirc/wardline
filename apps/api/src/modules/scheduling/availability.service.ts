import { Injectable } from '@nestjs/common';
import {
  schedulingProblem,
  type AvailabilityBlock,
  type AvailabilityException,
  type AvailabilityQuery,
  type CreateException,
  type CreateProvider,
  type ExceptionCreated,
  type Provider,
  type ProviderAvailability,
  type ReplaceAvailability,
} from '@wardline/contracts';
import { Prisma, type Db } from '@wardline/db';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { conflict, forbidden, notFound, unprocessable } from '../../platform/problem';
import { grantOf, reaches } from './access';
import { APPOINTMENT_PARTS, toScheduled } from './appointment-views';
import { endFromDbTime, endToDbTime, fromDbDate, fromDbTime, toDbDate, toDbTime } from './columns';
import { Directory } from './directory';
import { lockProvider, type LockedProvider } from './scheduling.sql';

const DAY_MS = 86_400_000;

type BlockRow = Prisma.ProviderAvailabilityGetPayload<object>;
type ExceptionRow = Prisma.AvailabilityExceptionGetPayload<object>;

const toBlock = (row: BlockRow): AvailabilityBlock => ({
  id: row.id,
  clinicId: row.clinicId,
  weekday: row.weekday,
  startsLocal: fromDbTime(row.startsLocal),
  endsLocal: endFromDbTime(row.endsLocal),
  capacity: row.capacity,
  validFrom: fromDbDate(row.validFrom),
  validTo: row.validTo && fromDbDate(row.validTo),
});

const toException = (row: ExceptionRow): AvailabilityException => ({
  id: row.id,
  providerId: row.providerId,
  clinicId: row.clinicId,
  allClinics: row.allClinics,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
  reason: row.reason,
});

/** One clinic, some clinics, or with `undefined` every clinic in the group. */
type ClinicFilter = string | { in: string[] } | undefined;

/** Who can be booked, their weekly hours and the times they are away. */
@Injectable()
export class AvailabilityService {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
    private readonly directory: Directory,
  ) {}

  /** The providers who see patients at one clinic, now or from a day to come, by name. */
  async providersAt(ctx: TenantContext, clinicId: string): Promise<Provider[]> {
    if (!reaches(grantOf(ctx, 'availability:read'), clinicId)) throw forbidden();
    const db = this.db.for(ctx);
    const rows = await db.provider.findMany({
      where: { staffMemberId: { in: await this.directory.clinicalStaffAt(ctx, db, clinicId) } },
      select: { id: true, staffMemberId: true },
    });
    // Names are Clinics' to give, so the order is made here and not in the query.
    const names = await this.directory.namesOf(
      ctx,
      db,
      rows.map((row) => row.staffMemberId),
    );
    return rows
      .map((row) => ({ ...row, displayName: names.get(row.staffMemberId) ?? '' }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id));
  }

  /**
   * Makes a staff member bookable. A clinic admin does it for someone who is a physician or a
   * nurse at a clinic that admin runs.
   */
  async addProvider(ctx: TenantContext, { staffMemberId }: CreateProvider): Promise<Provider> {
    const db = this.db.for(ctx);
    const person = await this.directory.openRolesOf(ctx, db, staffMemberId);
    if (!person) throw notFound('staff-member');
    const grant = grantOf(ctx, 'provider:manage');
    const roles = person.roles.filter(({ clinicId }) => reaches(grant, clinicId));
    if (roles.length === 0) {
      await this.audit.record(ctx, db, {
        action: 'provider:manage',
        resourceType: 'staff-member',
        resourceId: staffMemberId,
        outcome: 'denied',
      });
      throw forbidden();
    }
    if (!roles.some(({ role }) => role === 'physician' || role === 'nurse')) {
      throw unprocessable(schedulingProblem.notAClinician);
    }
    try {
      const id = await this.db.transaction(ctx, async (tx) => {
        const provider = await tx.provider.create({
          data: { clinicGroupId: ctx.clinicGroupId, staffMemberId },
          select: { id: true },
        });
        // Who made this person bookable, kept like the other changes to staff.
        await this.audit.record(ctx, tx, {
          action: 'provider:manage',
          resourceType: 'staff-member',
          resourceId: staffMemberId,
        });
        return provider.id;
      });
      return { id, staffMemberId, displayName: person.displayName };
    } catch (error) {
      // The database allows one provider for each staff member.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw conflict(schedulingProblem.alreadyAProvider);
      }
      throw error;
    }
  }

  /** A provider's hours, at one clinic or at every clinic the caller may see. */
  async read(
    ctx: TenantContext,
    providerId: string,
    { clinicId }: AvailabilityQuery = {},
  ): Promise<ProviderAvailability> {
    const grant = grantOf(ctx, 'availability:read');
    if (clinicId && !reaches(grant, clinicId)) throw forbidden();
    const db = this.db.for(ctx);
    if (!(await db.provider.findUnique({ where: { id: providerId }, select: { id: true } }))) {
      throw notFound('provider');
    }
    const clinics = clinicId ?? (grant.group ? undefined : { in: [...grant.clinicIds] });
    return this.view(ctx, db, providerId, clinics);
  }

  /**
   * Replaces every block of one weekday at one clinic, if nobody has changed the provider's
   * hours since the caller read them.
   */
  async replaceWeekday(
    ctx: TenantContext,
    providerId: string,
    { version, clinicId, weekday, blocks }: ReplaceAvailability,
  ): Promise<ProviderAvailability> {
    await this.requireChange(ctx, providerId, clinicId);
    return this.db.transaction(ctx, async (tx) => {
      // With the lock held, the version cannot move between this check and the write.
      const provider = await this.lock(ctx, tx, providerId);
      if (provider.version !== version) throw conflict(schedulingProblem.versionConflict);
      await this.requireWorksAt(ctx, tx, provider, clinicId);
      await tx.providerAvailability.deleteMany({ where: { providerId, clinicId, weekday } });
      await tx.providerAvailability.createMany({
        data: blocks.map((block) => ({
          clinicGroupId: ctx.clinicGroupId,
          providerId,
          clinicId,
          weekday,
          startsLocal: toDbTime(block.startsLocal),
          endsLocal: endToDbTime(block.endsLocal),
          capacity: block.capacity,
          validFrom: toDbDate(block.validFrom),
          validTo: block.validTo ? toDbDate(block.validTo) : null,
        })),
      });
      await tx.provider.update({ where: { id: providerId }, data: { version: { increment: 1 } } });
      return this.view(ctx, tx, providerId, clinicId);
    });
  }

  /**
   * Marks a provider as away, from one clinic or from all of them. Appointments inside the
   * exception stay as they are.
   */
  async addException(
    ctx: TenantContext,
    providerId: string,
    input: CreateException,
  ): Promise<ExceptionCreated> {
    await this.requireChange(ctx, providerId, input.clinicId, input.allClinics);
    const endsAt = new Date(input.endsAt);
    if (endsAt <= new Date()) throw unprocessable(schedulingProblem.exceptionInThePast);
    return this.db.transaction(ctx, async (tx) => {
      // A booking that is being made right now either sees the exception or is finished.
      const provider = await this.lock(ctx, tx, providerId);
      await this.requireWorksAt(ctx, tx, provider, input.clinicId);
      const row = await tx.availabilityException.create({
        data: {
          clinicGroupId: ctx.clinicGroupId,
          providerId,
          clinicId: input.clinicId,
          allClinics: input.allClinics,
          startsAt: new Date(input.startsAt),
          endsAt,
          reason: input.reason,
          createdByAccountId: 'accountId' in ctx.actor ? ctx.actor.accountId : null,
        },
      });
      return { ...toException(row), appointments: await this.inside(ctx, tx, row) };
    });
  }

  /**
   * The appointments that an exception leaves standing: those of the provider that still hold
   * a place during it, at the clinic or, for one that covers all clinics, at each clinic where
   * the caller may read appointments. Showing them is recorded like any other list.
   */
  private async inside(ctx: TenantContext, tx: Db, exception: ExceptionRow) {
    const { providerId, clinicId, startsAt, endsAt } = exception;
    const reach = grantOf(ctx, 'appointment:read');
    const rows = await tx.appointment.findMany({
      where: {
        providerId,
        clinicId: exception.allClinics ? undefined : clinicId,
        status: { in: ['booked', 'confirmed'] },
        // No appointment is longer than a day, so none that began earlier reaches in.
        startsAt: { lt: endsAt, gt: new Date(startsAt.getTime() - DAY_MS) },
        endsAt: { gt: startsAt },
      },
      include: APPOINTMENT_PARTS,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    const shown = rows.filter((row) => reaches(reach, row.clinicId));
    if (shown.length > 0) {
      await this.audit.record(ctx, tx, {
        action: 'appointment:read',
        resourceType: 'patient',
        resourceIds: [...new Set(shown.map((row) => row.patientId))],
        clinicId,
      });
    }
    return shown.map(toScheduled);
  }

  async removeException(
    ctx: TenantContext,
    providerId: string,
    exceptionId: string,
  ): Promise<void> {
    const exception = await this.db.for(ctx).availabilityException.findFirst({
      where: { id: exceptionId, providerId, deletedAt: null },
      select: { clinicId: true, allClinics: true },
    });
    if (!exception) throw notFound('exception');
    await this.requireChange(ctx, providerId, exception.clinicId, exception.allClinics);
    await this.db.transaction(ctx, async (tx) => {
      // A booking that is being made right now sees the exception, or sees it gone.
      await this.lock(ctx, tx, providerId);
      await tx.availabilityException.updateMany({
        where: { id: exceptionId, deletedAt: null },
        data: { deletedAt: new Date() },
      });
    });
  }

  private async view(
    ctx: TenantContext,
    db: Db,
    providerId: string,
    clinicId: ClinicFilter,
  ): Promise<ProviderAvailability> {
    const { version } = await db.provider.findUniqueOrThrow({
      where: { id: providerId },
      select: { version: true },
    });
    const blocks = await db.providerAvailability.findMany({
      where: { providerId, clinicId, deletedAt: null },
      orderBy: [
        { clinicId: 'asc' },
        { weekday: 'asc' },
        { startsLocal: 'asc' },
        { validFrom: 'asc' },
      ],
    });
    // The clinic that was asked for is named even when it has no hours yet.
    const clinicIds = new Set(blocks.map((block) => block.clinicId));
    if (typeof clinicId === 'string') clinicIds.add(clinicId);
    const view: ProviderAvailability = {
      providerId,
      version,
      clinics: await this.directory.zonesOf(ctx, db, [...clinicIds]),
      blocks: blocks.map(toBlock),
    };
    // Patients and service clients see the hours, and not when or why a provider is away.
    if (ctx.actor.kind !== 'staff' && ctx.actor.kind !== 'system') return view;
    const exceptions = await db.availabilityException.findMany({
      where: {
        providerId,
        deletedAt: null,
        endsAt: { gt: new Date() },
        OR: [{ clinicId }, { allClinics: true }],
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    return { ...view, exceptions: exceptions.map(toException) };
  }

  /**
   * A clinic admin changes the hours of anyone at their clinic. Physicians change their own.
   * Marking a provider as away everywhere needs that right at every clinic where the provider
   * works, which providers have for themselves. A refusal is recorded outside any
   * transaction, so that it survives.
   */
  private async requireChange(
    ctx: TenantContext,
    providerId: string,
    clinicId: string,
    everywhere = false,
  ) {
    const db = this.db.for(ctx);
    const provider = await db.provider.findUnique({
      where: { id: providerId },
      select: { staffMemberId: true },
    });
    if (!provider) throw notFound('provider');
    const grant = grantOf(ctx, 'availability:update');
    const { actor } = ctx;
    const own = actor.kind === 'staff' && actor.staffMemberId === provider.staffMemberId;
    const may = (id: string) => reaches(grant, id) || (own && grant.ownClinicIds.includes(id));
    // Away everywhere is the provider's own to say, wherever they work.
    const clinics =
      everywhere && !own ? await this.directory.clinicsOf(ctx, db, provider.staffMemberId) : [];
    if ([clinicId, ...clinics].every(may)) return;
    await this.audit.record(ctx, db, {
      action: 'availability:update',
      resourceType: 'provider',
      resourceId: providerId,
      clinicId,
      outcome: 'denied',
    });
    throw forbidden();
  }

  private async lock(ctx: TenantContext, tx: Db, providerId: string): Promise<LockedProvider> {
    const provider = await lockProvider(tx, ctx.clinicGroupId, providerId);
    if (!provider) throw notFound('provider');
    return provider;
  }

  private async requireWorksAt(
    ctx: TenantContext,
    tx: Db,
    provider: LockedProvider,
    clinicId: string,
  ) {
    // Any role is not enough: someone who only helps at the desk here is not booked here.
    const staff = await this.directory.clinicalStaffAt(ctx, tx, clinicId);
    if (!staff.includes(provider.staffMemberId)) {
      throw unprocessable(schedulingProblem.providerNotAtClinic);
    }
  }
}
