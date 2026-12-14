import { DateTime, IANAZone } from 'luxon';

/** A calendar date at a clinic, as YYYY-MM-DD. It has no time and no zone. */
export type LocalDate = string;
/** A wall-clock time at a clinic, as HH:MM. */
export type LocalTime = string;

const DAY_MS = 86_400_000;

export function isTimeZone(zone: string): boolean {
  return IANAZone.isValidZone(zone);
}

function zoneOf(zone: string): IANAZone {
  if (!isTimeZone(zone)) throw new RangeError(`Unknown time zone: ${zone}`);
  return IANAZone.create(zone);
}

function utcDate(date: LocalDate): DateTime {
  const parsed = DateTime.fromISO(date, { zone: 'utc' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !parsed.isValid) {
    throw new RangeError(`Not a date: ${date}`);
  }
  return parsed;
}

function minutesOf(time: LocalTime): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new RangeError(`Not a time: ${time}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * The moment a clinic's clocks show this date and time. Returns null for a time that does not
 * exist because clocks went forward. When clocks go back and the time happens twice, returns
 * the first.
 */
export function toInstant(date: LocalDate, time: LocalTime, zone: string): Date | null {
  const iana = zoneOf(zone);
  const asIfUtc = utcDate(date).toMillis() + minutesOf(time) * 60_000;
  // The zone's offset a day either side covers both possibilities around a clock change.
  const offsets = new Set([iana.offset(asIfUtc - DAY_MS), iana.offset(asIfUtc + DAY_MS)]);
  const matches = [...offsets]
    .map((offset) => ({ offset, instant: asIfUtc - offset * 60_000 }))
    .filter(({ offset, instant }) => iana.offset(instant) === offset)
    .map(({ instant }) => instant);
  return matches.length === 0 ? null : new Date(Math.min(...matches));
}

/** The calendar date at the clinic at this moment. */
export function localDateAt(instant: Date, zone: string): LocalDate {
  zoneOf(zone);
  return DateTime.fromJSDate(instant, { zone }).toFormat('yyyy-MM-dd');
}

/** The moment as the clinic's clocks show it, with their offset: `2026-12-14T09:00:00-06:00`. */
export function clinicTimeAt(instant: Date, zone: string): string {
  zoneOf(zone);
  return DateTime.fromJSDate(instant, { zone }).toFormat("yyyy-MM-dd'T'HH:mm:ssZZ");
}

/** The wall-clock time at the clinic at this moment. */
export function localTimeAt(instant: Date, zone: string): LocalTime {
  zoneOf(zone);
  return DateTime.fromJSDate(instant, { zone }).toFormat('HH:mm');
}

export function addDays(date: LocalDate, days: number): LocalDate {
  return utcDate(date).plus({ days }).toFormat('yyyy-MM-dd');
}

/** 1 is Monday and 7 is Sunday. */
export function weekdayOf(date: LocalDate): number {
  return utcDate(date).weekday;
}

/**
 * The first moment of a clinic's day and the first moment of the next. Not always 24 hours.
 * Each day begins exactly where the one before it ended, even where midnight happens twice.
 */
export function dayBounds(date: LocalDate, zone: string): { start: Date; end: Date } {
  return { start: startOfDay(date, zone), end: startOfDay(addDays(date, 1), zone) };
}

function startOfDay(date: LocalDate, zone: string): Date {
  // Some zones skip midnight when clocks go forward. The day then starts right after the gap.
  return (
    toInstant(date, '00:00', zone) ?? DateTime.fromISO(date, { zone }).startOf('day').toJSDate()
  );
}

/** Midnight at the end of a day, which only the end of a block can be. */
export const END_OF_DAY = '24:00';

export interface Slot {
  startsAt: Date;
  endsAt: Date;
}

/**
 * Cuts one availability block into slots that fit inside it. Leaves out slots that start in an
 * hour the clocks skip, or that would run into one. A block may end at "24:00", which is
 * midnight at the end of its day.
 */
export function slotsInBlock(block: {
  date: LocalDate;
  zone: string;
  startsLocal: LocalTime;
  endsLocal: LocalTime;
  durationMinutes: number;
  stepMinutes?: number;
}): Slot[] {
  const step = block.stepMinutes ?? block.durationMinutes;
  if (block.durationMinutes <= 0 || step <= 0) throw new RangeError('Slots need a length');
  const iana = zoneOf(block.zone);
  const end = block.endsLocal === END_OF_DAY ? 24 * 60 : minutesOf(block.endsLocal);
  const last = end - block.durationMinutes;
  const slots: Slot[] = [];
  for (let minute = minutesOf(block.startsLocal); minute <= last; minute += step) {
    const time = `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
    const startsAt = toInstant(block.date, time, block.zone);
    if (!startsAt) continue;
    const endsAt = new Date(startsAt.getTime() + block.durationMinutes * 60_000);
    // Just before the end, so a slot that finishes exactly when the clocks change still counts.
    const clocksWentForward = iana.offset(endsAt.getTime() - 1) > iana.offset(startsAt.getTime());
    if (!clocksWentForward) slots.push({ startsAt, endsAt });
  }
  return slots;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** For people to read, in the clinic's zone. */
export function formatAtClinic(
  instant: Date,
  zone: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
  locale = 'en-US',
): string {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: zone }).format(instant);
}
