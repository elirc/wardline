import { Injectable } from '@nestjs/common';
import { schedulingProblem, type Slot, type SlotList, type SlotsQuery } from '@wardline/contracts';
import type { Db } from '@wardline/db';
import { dayBounds, localDateAt, type LocalDate } from '@wardline/time';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { forbidden, notFound, unprocessable } from '../../platform/problem';
import { grantOf, reaches } from './access';
import { endFromDbTime, fromDbDate, fromDbTime, toDbDate } from './columns';
import { Directory } from './directory';
import { placesTaken } from './scheduling.sql';
import { openSlots, type SlotSearch } from './slots';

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

    const range = { clinicId, providerId, from, to, minutes: type.minutes };
    const found = await this.gather(db, ctx.clinicGroupId, zone, range, now);
    return { timeZone: zone, items: openSlots(found) };
  }

  /**
   * The open slot of this length that starts at this moment with this provider, or null when
   * the time is not free. It is the same search as the list, for the one day, so the two never
   * disagree. `capacity` is how many appointments the provider's hours allow at that time.
   */
  async find(
    ctx: TenantContext,
    db: Db,
    wanted: { clinicId: string; providerId: string; minutes: number; startsAt: Date },
    now = new Date(),
  ): Promise<(Slot & { capacity: number }) | null> {
    const { clinicId, providerId, minutes } = wanted;
    const zone = await zoneOf(db, clinicId);
    const date = localDateAt(wanted.startsAt, zone);
    const range = { clinicId, providerId, from: date, to: date, minutes };
    const found = await this.gather(db, ctx.clinicGroupId, zone, range, now);
    const startsAt = wanted.startsAt.toISOString();
    const at = (slots: Slot[]) => slots.find((slot) => slot.startsAt === startsAt);
    const slot = at(openSlots(found));
    // With nothing booked, the places left are all the places there are.
    const empty = at(openSlots({ ...found, booked: [] }));
    return slot && empty ? { ...slot, capacity: empty.placesLeft } : null;
  }

  /** Reads everything that decides which slots are open at a clinic on some days. */
  private async gather(
    db: Db,
    clinicGroupId: string,
    zone: string,
    range: {
      clinicId: string;
      providerId?: string;
      from: LocalDate;
      to: LocalDate;
      minutes: number;
    },
    now: Date,
  ): Promise<SlotSearch> {
    const { clinicId, providerId, from, to, minutes } = range;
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
    const span = { start: dayBounds(from, zone).start, end: dayBounds(to, zone).end };
    const exceptions = await db.availabilityException.findMany({
      where: {
        // One that is for another clinic only does not count here.
        OR: [{ clinicId }, { allClinics: true }],
        providerId: { in: providerIds },
        deletedAt: null,
        startsAt: { lt: span.end },
        endsAt: { gt: span.start },
      },
      select: { providerId: true, startsAt: true, endsAt: true },
    });
    // Appointments at any clinic count: a provider is one person.
    const booked = await placesTaken(db, clinicGroupId, providerIds, {
      startsAt: span.start,
      endsAt: span.end,
    });

    return { zone, from, to, minutes, now, blocks, working, exceptions, booked };
  }
}
