import { Injectable, Logger } from '@nestjs/common';
import type { Db } from '@wardline/db';
import { dayBounds, END_OF_DAY, type LocalDate, type LocalTime } from '@wardline/time';
import { systemContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { Scheduled } from '../../platform/events';
import {
  clinicDays,
  inPieces,
  rebuiltRange,
  REBUILT_DAYS,
  type ClinicFacts,
  type DateRange,
  type RolePeriod,
  type Span,
} from './clinic-day';
import { lockClinicDays, saveClinicDays } from './reporting.sql';

const JOB = 'report-clinic-days';
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

// Prisma carries a `date` as midnight UTC, and a `time` as that time on 1 January 1970.
const toDbDate = (date: LocalDate) => new Date(`${date}T00:00:00Z`);
const fromDbDate = (value: Date): LocalDate => value.toISOString().slice(0, 10);
const fromDbTime = (value: Date): LocalTime => value.toISOString().slice(11, 16);

interface ClinicToBuild {
  id: string;
  clinicGroupId: string;
  timeZone: string;
}

function grouped<T, V>(items: readonly T[], keyOf: (item: T) => string, valueOf: (item: T) => V) {
  const groups = new Map<string, V[]>();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), valueOf(item)]);
  }
  return groups;
}

/**
 * Builds `report_clinic_days`. It reads Scheduling's and Clinics' tables itself, which the
 * domain map allows the worker jobs of Reporting and nobody else (rule 1), and it writes to
 * its own table only.
 */
@Injectable()
export class ClinicDaysJob {
  private readonly logger = new Logger(ClinicDaysJob.name);

  constructor(private readonly db: Database) {}

  // Every hour and not once a night: the clinics are in different zones, so there is no hour
  // when yesterday is over at all of them. A day is in the report within an hour of its end.
  @Scheduled(JOB, HOUR_MS)
  async run(): Promise<void> {
    await this.rebuild();
  }

  /**
   * Rebuilds the last 35 days of every clinic of every group, and returns how many rows it
   * added or changed. Safe to repeat and to run twice at once. A clinic that fails is logged
   * and does not stop the others. The run then fails as a whole, and the next one tries again.
   *
   * With more `days` it reaches further back: once after the full seed, or after the worker
   * was down for longer than 35 days. Those days are built in pieces of 35.
   */
  async rebuild(now = new Date(), days = REBUILT_DAYS): Promise<number> {
    const clinics = await this.db.unscoped.clinic.findMany({
      select: { id: true, clinicGroupId: true, timeZone: true },
      orderBy: { id: 'asc' },
    });
    let changed = 0;
    let failed = 0;
    for (const clinic of clinics) {
      try {
        for (const piece of inPieces(rebuiltRange(now, clinic.timeZone, days))) {
          changed += await this.rebuildClinic(clinic, piece);
        }
      } catch (error) {
        failed += 1;
        this.logger.error({ msg: 'clinic days not rebuilt', clinicId: clinic.id, err: error });
      }
    }
    if (failed > 0) throw new Error(`${failed} of ${clinics.length} clinics were not rebuilt`);
    return changed;
  }

  private rebuildClinic(clinic: ClinicToBuild, range: DateRange): Promise<number> {
    const { id, clinicGroupId } = clinic;
    return this.db.transaction(systemContext(clinicGroupId, JOB), async (tx) => {
      // The scheduler starts one run at a time, and starts a second when it takes a worker for
      // dead. That one waits here, and then reads what is true after the first has finished.
      await lockClinicDays(tx, clinicGroupId, id);
      const facts = await this.factsOf(tx, clinic, range);
      return saveClinicDays(tx, clinicGroupId, id, clinicDays(range, facts));
    });
  }

  /** `tx` is scoped to the clinic's group, so every read below stays inside it. */
  private async factsOf(
    tx: Db,
    clinic: ClinicToBuild,
    { from, to }: DateRange,
  ): Promise<ClinicFacts> {
    const { id: clinicId, timeZone: zone } = clinic;
    const start = dayBounds(from, zone).start;
    const end = dayBounds(to, zone).end;

    const blocks = await tx.providerAvailability.findMany({
      where: {
        clinicId,
        deletedAt: null,
        validFrom: { lte: toDbDate(to) },
        OR: [{ validTo: null }, { validTo: { gte: toDbDate(from) } }],
      },
      include: { provider: { select: { staffMemberId: true } } },
    });
    const staffOf = new Map(
      blocks.map((block) => [block.providerId, block.provider.staffMemberId]),
    );
    const providerIds = [...staffOf.keys()];

    // Hours count on the dates of a clinical role at this clinic, as in slot search. Unlike
    // slot search, somebody who has left since still counts: their roles ended on their last
    // day, and the days before it were worked.
    const roles = await tx.staffAssignment.findMany({
      where: {
        clinicId,
        role: { in: ['physician', 'nurse'] },
        staffMemberId: { in: [...staffOf.values()] },
      },
      select: { staffMemberId: true, startsOn: true, endsOn: true },
    });
    const periods = grouped(
      roles,
      (role) => role.staffMemberId,
      (role): RolePeriod => ({
        startsOn: fromDbDate(role.startsOn),
        endsOn: role.endsOn && fromDbDate(role.endsOn),
      }),
    );

    const exceptions = await tx.availabilityException.findMany({
      where: {
        // One that is for another clinic only takes nothing away here.
        OR: [{ clinicId }, { allClinics: true }],
        providerId: { in: providerIds },
        deletedAt: null,
        startsAt: { lt: end },
        endsAt: { gt: start },
      },
      select: { providerId: true, startsAt: true, endsAt: true },
      orderBy: { startsAt: 'asc' },
    });

    // By the clinic of the appointment, so a provider who works at two clinics is counted
    // where the patient was seen. None is longer than a day, so one that began up to a day
    // before the range can still reach into its first day.
    const appointments = await tx.appointment.findMany({
      where: { clinicId, startsAt: { gt: new Date(start.getTime() - DAY_MS), lt: end } },
      select: { id: true, startsAt: true, endsAt: true, status: true },
    });
    // A move cancels the old row, and the new one points back at it. Only a cancelled row can
    // have been moved, so only those are looked up.
    const cancelled = appointments.filter(({ status }) => status === 'cancelled');
    const replacements = await tx.appointment.findMany({
      where: { rescheduledFromId: { in: cancelled.map(({ id }) => id) } },
      select: { rescheduledFromId: true },
    });
    const moved = new Set(replacements.map(({ rescheduledFromId }) => rescheduledFromId));

    return {
      zone,
      hours: blocks.map((block) => {
        const endsLocal = fromDbTime(block.endsLocal);
        return {
          providerId: block.providerId,
          weekday: block.weekday,
          startsLocal: fromDbTime(block.startsLocal),
          // A block that ends at midnight stores 00:00.
          endsLocal: endsLocal === '00:00' ? END_OF_DAY : endsLocal,
          capacity: block.capacity,
          validFrom: fromDbDate(block.validFrom),
          validTo: block.validTo && fromDbDate(block.validTo),
        };
      }),
      working: new Map(providerIds.map((id) => [id, periods.get(staffOf.get(id) ?? '') ?? []])),
      away: grouped(
        exceptions,
        (exception) => exception.providerId,
        ({ startsAt, endsAt }): Span => ({ startsAt, endsAt }),
      ),
      appointments: appointments.map(({ id, ...appointment }) => ({
        ...appointment,
        moved: moved.has(id),
      })),
    };
  }
}
