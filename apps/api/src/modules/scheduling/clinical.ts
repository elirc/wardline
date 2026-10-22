import type { LocalDate } from '@wardline/time';

/** The roles that see patients. Only someone who holds one at a clinic can be booked there. */
export const CLINICAL: readonly string[] = ['physician', 'nurse'];

/** Local dates, both included, on which someone is a physician or a nurse at a clinic. */
export interface ClinicalPeriod {
  startsOn: LocalDate;
  /** Empty while the role is open-ended. */
  endsOn: LocalDate | null;
}

/** Whether one of the periods includes this date. */
export function covers(periods: readonly ClinicalPeriod[] | undefined, date: LocalDate): boolean {
  return (periods ?? []).some(
    ({ startsOn, endsOn }) => startsOn <= date && (endsOn === null || date <= endsOn),
  );
}

/** Whether one of the periods is running on this date or still to come. */
export function notOver(periods: readonly ClinicalPeriod[] | undefined, date: LocalDate): boolean {
  return (periods ?? []).some(({ endsOn }) => endsOn === null || date <= endsOn);
}
