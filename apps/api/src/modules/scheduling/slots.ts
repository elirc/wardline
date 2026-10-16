import type { Slot } from '@wardline/contracts';
import {
  addDays,
  localTimeAt,
  slotsInBlock,
  weekdayOf,
  type LocalDate,
  type LocalTime,
} from '@wardline/time';
import { covers, type ClinicalPeriod } from './directory';

/** Hours a provider works every week at the clinic that is being searched. */
export interface WeeklyBlock {
  providerId: string;
  weekday: number;
  startsLocal: LocalTime;
  endsLocal: LocalTime;
  capacity: number;
  validFrom: LocalDate;
  validTo: LocalDate | null;
}

/** A stretch of a provider's time that is spoken for: an exception, or a booked appointment. */
export interface Busy {
  providerId: string;
  startsAt: Date;
  endsAt: Date;
}

export interface SlotSearch {
  zone: string;
  /** Local dates at the clinic, both included. */
  from: LocalDate;
  to: LocalDate;
  /** The length of the appointment type. Slots follow each other without a gap. */
  minutes: number;
  now: Date;
  blocks: readonly WeeklyBlock[];
  /** When each provider is a physician or a nurse at the clinic, by provider ID. */
  working: ReadonlyMap<string, readonly ClinicalPeriod[]>;
  exceptions: readonly Busy[];
  /** Appointments that hold a place, at any clinic: a provider is one person. */
  booked: readonly Busy[];
}

function byProvider(list: readonly Busy[]): Map<string, Busy[]> {
  const groups = new Map<string, Busy[]>();
  for (const busy of list) {
    const group = groups.get(busy.providerId);
    if (group) group.push(busy);
    else groups.set(busy.providerId, [busy]);
  }
  return groups;
}

/**
 * The slots that can still be booked (ADR 5): inside a block that is valid on the day, on a day
 * when the provider is a physician or a nurse at the clinic, in the future, outside every
 * exception, and with a place left. A booking takes a place in every
 * slot it overlaps, even partly.
 */
export function openSlots(search: SlotSearch): Slot[] {
  const { zone, minutes, now } = search;
  const exceptions = byProvider(search.exceptions);
  const booked = byProvider(search.booked);
  const slots: Slot[] = [];

  for (let date = search.from; date <= search.to; date = addDays(date, 1)) {
    const weekday = weekdayOf(date);
    for (const block of search.blocks) {
      const applies =
        block.weekday === weekday &&
        block.validFrom <= date &&
        (block.validTo === null || date <= block.validTo) &&
        covers(search.working.get(block.providerId), date);
      if (!applies) continue;
      const away = exceptions.get(block.providerId) ?? [];
      const taken = booked.get(block.providerId) ?? [];

      // The time package leaves out the hour that clocks skip, and offers a repeated one once.
      for (const { startsAt, endsAt } of slotsInBlock({
        ...block,
        date,
        zone,
        durationMinutes: minutes,
      })) {
        const overlaps = (busy: Busy) => busy.startsAt < endsAt && startsAt < busy.endsAt;
        if (startsAt <= now || away.some(overlaps)) continue;
        const placesLeft = block.capacity - taken.filter(overlaps).length;
        if (placesLeft < 1) continue;
        slots.push({
          providerId: block.providerId,
          startsAt: startsAt.toISOString(),
          endsAt: endsAt.toISOString(),
          localDate: date,
          localTime: localTimeAt(startsAt, zone),
          placesLeft,
        });
      }
    }
  }
  // Every moment is written the same way, so the text sorts as the moments do.
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return slots.sort((a, b) => order(a.startsAt, b.startsAt) || order(a.providerId, b.providerId));
}
