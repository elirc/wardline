import { z } from 'zod';
import { atMostDays, id, localDate } from './common';

/**
 * Reports, under /api/v1. They hold counts and totals, never anything about one patient. Dates
 * are those on the clinic's own calendar, and the answer names its zone.
 */

export const MAX_REPORT_DAYS = 92;

/** GET /reports/clinic-days, for one clinic and a range of its dates, both included. */
export const clinicDaysQuery = z
  .object({ clinicId: id, from: localDate, to: localDate })
  .superRefine(atMostDays(MAX_REPORT_DAYS));
export type ClinicDaysQuery = z.infer<typeof clinicDaysQuery>;

const count = z.number().int().min(0);

/** What a clinic offered and what became of its appointments, on one day or over several. */
export const clinicDayNumbers = z.object({
  /** Minutes the providers offered. A block for four patients at once offers four times its length. */
  availableMinutes: count,
  /** Minutes of the appointments that held a place: all but the cancelled, a no-show included. */
  bookedMinutes: count,
  /**
   * Booked minutes over available minutes. Null when nothing was offered. It can pass 1, when
   * appointments stand outside the hours that are in the table now.
   */
  utilisation: z.number().min(0).nullable(),
  /** Appointments that held a place. */
  appointments: count,
  /** The patient came: checked in, and perhaps completed since. */
  attended: count,
  /** Of those who came, the visits that were completed. */
  completed: count,
  noShows: count,
  /**
   * Still booked or confirmed after the day: nobody has said whether the patient came. They
   * are in neither half of the no-show rate, which settles as the desk closes them.
   */
  open: count,
  /** Cancelled for good. An appointment that was moved to another time is not one of these. */
  cancelled: count,
  /**
   * No-shows over the appointments with an outcome: no-shows and those who came. Cancelled
   * and open ones are left out. Null when no appointment has an outcome.
   */
  noShowRate: z.number().min(0).max(1).nullable(),
});
export type ClinicDayNumbers = z.infer<typeof clinicDayNumbers>;

export const clinicDay = clinicDayNumbers.extend({ localDate });
export type ClinicDay = z.infer<typeof clinicDay>;

export const clinicDaysReport = z.object({
  clinicId: id,
  timeZone: z.string(),
  /**
   * How many days of the range the report has. Fewer than were asked for means that the
   * totals do not cover the whole range.
   */
  days: count,
  /**
   * By date. A day is here once the nightly job has built it, which it does for days that are
   * over at the clinic. The job rebuilds the last 35 of them, and older ones stay as they were.
   */
  items: z.array(clinicDay),
  /** The days above together. The rates are worked out from the sums, not averaged over days. */
  totals: clinicDayNumbers,
});
export type ClinicDaysReport = z.infer<typeof clinicDaysReport>;
