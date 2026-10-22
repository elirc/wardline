import { Injectable } from '@nestjs/common';
import { schedulingProblem, type SlotList, type SlotsQuery } from '@wardline/contracts';
import { dayBounds } from '@wardline/time';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { forbidden, notFound, unprocessable } from '../../platform/problem';
import { grantOf, reaches } from './access';
import { endFromDbTime, fromDbDate, fromDbTime, toDbDate } from './columns';
import { Directory } from './directory';
import { placesTaken } from './scheduling.sql';
import { openSlots } from './slots';

/** Finds the times that can still be booked. */
@Injectable()
export class SlotsService {
  constructor(
    private readonly db: Database,
    private readonly directory: Directory,
  ) {}

  /** Open slots for one appointment type at one clinic, with any provider or a chosen one. */
  async search(ctx: TenantContext, query: SlotsQuery, now = new Date()): Promise<SlotList> {
    const { clinicId, providerId, from, to } = query;
    if (!reaches(grantOf(ctx, 'availability:read'), clinicId)) throw forbidden();
    const db = this.db.for(ctx);
    const zone = await this.directory.zoneOf(ctx, db, clinicId);

    const type = await db.appointmentType.findFirst({
      where: { id: query.typeId, deletedAt: null },
      select: { minutes: true, patientBookable: true },
    });
    if (!type) throw notFound('appointment-type');
    if (ctx.actor.kind === 'patient' && !type.patientBookable) {
      throw unprocessable(schedulingProblem.notBookableOnline);
    }
    if (providerId) {
      const provider = await db.provider.findUnique({
        where: { id: providerId },
        select: { id: true },
      });
      if (!provider) throw notFound('provider');
    }

    const rows = await db.providerAvailability.findMany({
      where: {
        clinicId,
        providerId,
        deletedAt: null,
        validFrom: { lte: toDbDate(to) },
        OR: [{ validTo: null }, { validTo: { gte: toDbDate(from) } }],
      },
    });
    const blocks = rows.map((row) => ({
      providerId: row.providerId,
      weekday: row.weekday,
      startsLocal: fromDbTime(row.startsLocal),
      endsLocal: endFromDbTime(row.endsLocal),
      capacity: row.capacity,
      validFrom: fromDbDate(row.validFrom),
      validTo: row.validTo && fromDbDate(row.validTo),
    }));

    const providerIds = [...new Set(blocks.map((block) => block.providerId))];
    // Hours stay in the table when Clinics ends or changes someone's role. Their slots must
    // not. So this is asked on every search, and for each date, not only when hours are written.
    const providers = await db.provider.findMany({
      where: { id: { in: providerIds } },
      select: { id: true, staffMemberId: true },
    });
    const periods = await this.directory.clinicalPeriods(
      ctx,
      db,
      clinicId,
      providers.map((provider) => provider.staffMemberId),
    );
    const working = new Map(
      providers.map(({ id, staffMemberId }) => [id, periods.get(staffMemberId) ?? []]),
    );
    const range = { start: dayBounds(from, zone).start, end: dayBounds(to, zone).end };
    const exceptions = await db.availabilityException.findMany({
      where: {
        // One that is for another clinic only does not count here.
        OR: [{ clinicId }, { allClinics: true }],
        providerId: { in: providerIds },
        deletedAt: null,
        startsAt: { lt: range.end },
        endsAt: { gt: range.start },
      },
      select: { providerId: true, startsAt: true, endsAt: true },
    });
    // Appointments at any clinic count: a provider is one person.
    const booked = await placesTaken(db, ctx.clinicGroupId, providerIds, {
      startsAt: range.start,
      endsAt: range.end,
    });

    return {
      timeZone: zone,
      items: openSlots({
        zone,
        from,
        to,
        minutes: type.minutes,
        now,
        blocks,
        working,
        exceptions,
        booked,
      }),
    };
  }
}
