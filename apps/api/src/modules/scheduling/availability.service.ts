import { Injectable } from '@nestjs/common';
import {
  schedulingProblem,
  type AvailabilityBlock,
  type AvailabilityException,
  type AvailabilityQuery,
  type CreateException,
  type ExceptionCreated,
  type Provider,
  type ProviderAvailability,
  type ReplaceAvailability,
} from '@wardline/contracts';
import type { Db, Prisma } from '@wardline/db';
import type { LocalTime } from '@wardline/time';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { forbidden, notFound, unprocessable } from '../../platform/problem';
import { grantOf, reaches } from './access';
import { fromDbDate, toDbDate, todayAt, worksAt } from './directory';
import { lockProvider, type LockedProvider } from './scheduling.sql';

/** A `time` column holds a wall-clock time, which Prisma passes as that time on 1 January 1970. */
const toDbTime = (time: LocalTime) => new Date(`1970-01-01T${time}:00Z`);
const fromDbTime = (value: Date): LocalTime => value.toISOString().slice(11, 16);

type BlockRow = Prisma.ProviderAvailabilityGetPayload<object>;
type ExceptionRow = Prisma.AvailabilityExceptionGetPayload<object>;

const toBlock = (row: BlockRow): AvailabilityBlock => ({
  id: row.id,
  clinicId: row.clinicId,
  weekday: row.weekday,
  startsLocal: fromDbTime(row.startsLocal),
  endsLocal: fromDbTime(row.endsLocal),
  capacity: row.capacity,
  validFrom: fromDbDate(row.validFrom),
  validTo: row.validTo && fromDbDate(row.validTo),
});

const toException = (row: ExceptionRow): AvailabilityException => ({
  id: row.id,
  providerId: row.providerId,
  clinicId: row.clinicId,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
  reason: row.reason,
});

/** Who can be booked, their weekly hours and the times they are away. */
@Injectable()
export class AvailabilityService {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /** The providers who work at one clinic, by name. */
  async providersAt(ctx: TenantContext, clinicId: string): Promise<Provider[]> {
    if (!reaches(grantOf(ctx, 'availability:read'), clinicId)) throw forbidden();
    const db = this.db.for(ctx);
    const today = await todayAt(db, clinicId);
    const rows = await db.provider.findMany({
      where: { staffMember: worksAt(clinicId, today) },
      select: { id: true, staffMemberId: true, staffMember: { select: { displayName: true } } },
      orderBy: [{ staffMember: { displayName: 'asc' } }, { id: 'asc' }],
    });
    return rows.map(({ staffMember, ...row }) => ({
      ...row,
      displayName: staffMember.displayName,
    }));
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

  /** Replaces every block of one weekday at one clinic. */
  async replaceWeekday(
    ctx: TenantContext,
    providerId: string,
    { clinicId, weekday, blocks }: ReplaceAvailability,
  ): Promise<ProviderAvailability> {
    await this.requireChange(ctx, providerId, clinicId);
    return this.db.transaction(ctx, async (tx) => {
      // Two replacements of the same day would otherwise both find it empty and both fill it.
      const provider = await this.lock(ctx, tx, providerId);
      await this.requireWorksAt(tx, provider, clinicId);
      await tx.providerAvailability.deleteMany({ where: { providerId, clinicId, weekday } });
      await tx.providerAvailability.createMany({
        data: blocks.map((block) => ({
          clinicGroupId: ctx.clinicGroupId,
          providerId,
          clinicId,
          weekday,
          startsLocal: toDbTime(block.startsLocal),
          endsLocal: toDbTime(block.endsLocal),
          capacity: block.capacity,
          validFrom: toDbDate(block.validFrom),
          validTo: block.validTo ? toDbDate(block.validTo) : null,
        })),
      });
      return this.view(ctx, tx, providerId, clinicId);
    });
  }

  /** Marks a provider as away from a clinic. Appointments inside it stay as they are. */
  async addException(
    ctx: TenantContext,
    providerId: string,
    input: CreateException,
  ): Promise<ExceptionCreated> {
    await this.requireChange(ctx, providerId, input.clinicId);
    const endsAt = new Date(input.endsAt);
    if (endsAt <= new Date()) throw unprocessable(schedulingProblem.exceptionInThePast);
    return this.db.transaction(ctx, async (tx) => {
      // A booking that is being made right now either sees the exception or is finished.
      const provider = await this.lock(ctx, tx, providerId);
      await this.requireWorksAt(tx, provider, input.clinicId);
      const row = await tx.availabilityException.create({
        data: {
          clinicGroupId: ctx.clinicGroupId,
          providerId,
          clinicId: input.clinicId,
          startsAt: new Date(input.startsAt),
          endsAt,
          reason: input.reason,
          createdByAccountId: 'accountId' in ctx.actor ? ctx.actor.accountId : null,
        },
      });
      // Nothing can be booked yet, so nothing can be inside it.
      return { ...toException(row), appointments: [] };
    });
  }

  async removeException(
    ctx: TenantContext,
    providerId: string,
    exceptionId: string,
  ): Promise<void> {
    const db = this.db.for(ctx);
    const exception = await db.availabilityException.findFirst({
      where: { id: exceptionId, providerId, deletedAt: null },
      select: { clinicId: true },
    });
    if (!exception) throw notFound('exception');
    await this.requireChange(ctx, providerId, exception.clinicId);
    await db.availabilityException.updateMany({
      where: { id: exceptionId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }

  private async view(
    ctx: TenantContext,
    db: Db,
    providerId: string,
    clinicId: string | { in: string[] } | undefined,
  ): Promise<ProviderAvailability> {
    const blocks = await db.providerAvailability.findMany({
      where: { providerId, clinicId, deletedAt: null },
      orderBy: [
        { clinicId: 'asc' },
        { weekday: 'asc' },
        { startsLocal: 'asc' },
        { validFrom: 'asc' },
      ],
    });
    const view: ProviderAvailability = { providerId, blocks: blocks.map(toBlock) };
    // Patients and service clients see the hours, and not when or why a provider is away.
    if (ctx.actor.kind !== 'staff' && ctx.actor.kind !== 'system') return view;
    const exceptions = await db.availabilityException.findMany({
      where: { providerId, clinicId, deletedAt: null, endsAt: { gt: new Date() } },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    return { ...view, exceptions: exceptions.map(toException) };
  }

  /**
   * A clinic admin changes the hours of anyone at their clinic. Physicians change their own.
   * A refusal is recorded outside any transaction, so that it survives.
   */
  private async requireChange(ctx: TenantContext, providerId: string, clinicId: string) {
    const db = this.db.for(ctx);
    const provider = await db.provider.findUnique({
      where: { id: providerId },
      select: { staffMemberId: true },
    });
    if (!provider) throw notFound('provider');
    const grant = grantOf(ctx, 'availability:update');
    const { actor } = ctx;
    const own =
      actor.kind === 'staff' &&
      actor.staffMemberId === provider.staffMemberId &&
      grant.ownClinicIds.includes(clinicId);
    if (reaches(grant, clinicId) || own) return;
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

  private async requireWorksAt(tx: Db, provider: LockedProvider, clinicId: string) {
    const staffMember = await tx.staffMember.findFirst({
      where: { id: provider.staffMemberId, ...worksAt(clinicId, await todayAt(tx, clinicId)) },
      select: { id: true },
    });
    if (!staffMember) throw unprocessable(schedulingProblem.providerNotAtClinic);
  }
}
