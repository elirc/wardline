import type { AppointmentStatus } from '@wardline/db';
import {
  addDays,
  dayBounds,
  END_OF_DAY,
  localDateAt,
  slotsInBlock,
  toInstant,
  weekdayOf,
  type LocalDate,
  type LocalTime,
} from '@wardline/time';

/** How many days the job rebuilds for each clinic every hour. Older rows stay as they were. */
export const REBUILT_DAYS = 35;

const GRID_MINUTES = 5;
const MINUTE_MS = 60_000;

export interface Span {
  startsAt: Date;
  endsAt: Date;
}

/** Local dates at the clinic, both included. */
export interface DateRange {
  from: LocalDate;
  to: LocalDate;
}

/** Hours a provider works every week at the clinic. */
export interface WeeklyHours {
  providerId: string;
  weekday: number;
  startsLocal: LocalTime;
  endsLocal: LocalTime;
  capacity: number;
  validFrom: LocalDate;
  validTo: LocalDate | null;
}

/** Local dates, both included, on which a provider is a physician or a nurse at the clinic. */
export interface RolePeriod {
  startsOn: LocalDate;
  endsOn: LocalDate | null;
}

export interface ReportedAppointment extends Span {
  status: AppointmentStatus;
  /** Cancelled because it was moved: another appointment took its place. */
  moved: boolean;
}

/** What Scheduling's tables say about one clinic, for the days that are being built. */
export interface ClinicFacts {
  zone: string;
  hours: readonly WeeklyHours[];
  /** By provider ID. A provider who is not here holds no such role at the clinic. */
  working: ReadonlyMap<string, readonly RolePeriod[]>;
  /** When each provider is away from this clinic, by provider ID, in order of start. */
  away: ReadonlyMap<string, readonly Span[]>;
  /** The clinic's appointments, whatever their status. */
  appointments: readonly ReportedAppointment[];
}

/** One row of `report_clinic_days`, without the clinic. */
export interface DayNumbers {
  localDate: LocalDate;
  availableMinutes: number;
  bookedMinutes: number;
  appointmentCount: number;
  openCount: number;
  completedCount: number;
  cancelledCount: number;
  noShowCount: number;
}

/**
 * The last days that are over at the clinic, 35 of them unless told otherwise. Today is left
 * out, because half a day would read as a quiet one.
 */
export function rebuiltRange(now: Date, zone: string, days = REBUILT_DAYS): DateRange {
  const today = localDateAt(now, zone);
  return { from: addDays(today, -days), to: addDays(today, -1) };
}

/** The range in pieces of at most 35 days, oldest first, so that a year is not one transaction. */
export function inPieces({ from, to }: DateRange): DateRange[] {
  const pieces: DateRange[] = [];
  for (let start = from; start <= to; start = addDays(start, REBUILT_DAYS)) {
    const end = addDays(start, REBUILT_DAYS - 1);
    pieces.push({ from: start, to: end < to ? end : to });
  }
  return pieces;
}

const minutesOf = (time: LocalTime) =>
  time === END_OF_DAY ? 24 * 60 : Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/**
 * The stretches of real time that a block covers on a date. On nearly every day that is one
 * stretch, as long as the block. When the clocks change inside it, the time package decides,
 * so that the report agrees with slot search (ADR 5): an hour that is skipped is not offered,
 * and a repeated hour is offered once.
 */
function offered(date: LocalDate, zone: string, block: WeeklyHours): Span[] {
  const { startsLocal, endsLocal } = block;
  const startsAt = toInstant(date, startsLocal, zone);
  const endsAt =
    endsLocal === END_OF_DAY ? dayBounds(date, zone).end : toInstant(date, endsLocal, zone);
  const onTheClock = (minutesOf(endsLocal) - minutesOf(startsLocal)) * MINUTE_MS;
  if (startsAt && endsAt && endsAt.getTime() - startsAt.getTime() === onTheClock) {
    return [{ startsAt, endsAt }];
  }
  const spans: Span[] = [];
  const cells = slotsInBlock({ date, zone, startsLocal, endsLocal, durationMinutes: GRID_MINUTES });
  for (const cell of cells) {
    const last = spans[spans.length - 1];
    if (last && last.endsAt.getTime() === cell.startsAt.getTime()) last.endsAt = cell.endsAt;
    else spans.push({ ...cell });
  }
  return spans;
}

/**
 * How much of a span the busy stretches cover, in milliseconds. They come in order of their
 * start. Where two of them overlap, the time is counted once.
 */
function covered(span: Span, busy: readonly Span[]): number {
  const end = span.endsAt.getTime();
  let reached = span.startsAt.getTime();
  let total = 0;
  for (const { startsAt, endsAt } of busy) {
    const from = Math.max(startsAt.getTime(), reached);
    const to = Math.min(endsAt.getTime(), end);
    if (to > from) {
      total += to - from;
      reached = to;
    }
  }
  return total;
}

const covers = (periods: readonly RolePeriod[] | undefined, date: LocalDate) =>
  (periods ?? []).some(
    ({ startsOn, endsOn }) => startsOn <= date && (endsOn === null || date <= endsOn),
  );

/**
 * One day at one clinic.
 *
 * Available minutes follow the rules of slot search: a block counts on a date when it is valid
 * and the provider is a physician or a nurse at the clinic, less the time the provider is
 * away, and times its places. Booked minutes are those of every appointment that holds a
 * place, cut at the day's two midnights. The counts go to the day an appointment starts on.
 * One that is neither open, completed nor missed is checked in: the patient came.
 */
function clinicDay(date: LocalDate, facts: ClinicFacts): DayNumbers {
  const { zone } = facts;
  const bounds = dayBounds(date, zone);
  const day = { startsAt: bounds.start, endsAt: bounds.end };
  const weekday = weekdayOf(date);

  let availableMs = 0;
  for (const block of facts.hours) {
    const applies =
      block.weekday === weekday &&
      block.validFrom <= date &&
      (block.validTo === null || date <= block.validTo) &&
      covers(facts.working.get(block.providerId), date);
    if (!applies) continue;
    const away = facts.away.get(block.providerId) ?? [];
    for (const span of offered(date, zone, block)) {
      const length = span.endsAt.getTime() - span.startsAt.getTime();
      availableMs += (length - covered(span, away)) * block.capacity;
    }
  }

  let bookedMs = 0;
  const counts = {
    appointmentCount: 0,
    openCount: 0,
    completedCount: 0,
    cancelledCount: 0,
    noShowCount: 0,
  };
  for (const appointment of facts.appointments) {
    const { status, startsAt } = appointment;
    if (status !== 'cancelled') bookedMs += covered(day, [appointment]);
    if (startsAt < day.startsAt || startsAt >= day.endsAt) continue;
    if (status === 'cancelled') {
      // A move cancels the old row and books a new one. The patient did not cancel anything.
      if (!appointment.moved) counts.cancelledCount += 1;
      continue;
    }
    counts.appointmentCount += 1;
    // Nobody has said yet whether the patient came. After the day, only a check-in or a
    // no-show can follow, so the outcome is missing and the row will be built again.
    if (status === 'booked' || status === 'confirmed') counts.openCount += 1;
    if (status === 'completed') counts.completedCount += 1;
    if (status === 'no_show') counts.noShowCount += 1;
  }

  return {
    localDate: date,
    // An exception can begin or end between two minutes. A part of a minute is not offered.
    availableMinutes: Math.floor(availableMs / MINUTE_MS),
    bookedMinutes: Math.round(bookedMs / MINUTE_MS),
    ...counts,
  };
}

/** Every day of the range, oldest first. A clinic without hours gets days of zero minutes. */
export function clinicDays({ from, to }: DateRange, facts: ClinicFacts): DayNumbers[] {
  const days: DayNumbers[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) days.push(clinicDay(date, facts));
  return days;
}
