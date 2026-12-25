import { addDays, localDateAt, weekdayOf, type LocalDate } from '@wardline/time';

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * The day to show: the one in the address if it is a date, otherwise today on the clinic's
 * calendar. Late in the evening that is not the day on this computer's.
 */
export function dayToShow(asked: string | null, zone: string): LocalDate {
  try {
    if (asked) return addDays(asked, 0);
  } catch {
    // Not a date. Somebody edited the address.
  }
  return localDateAt(new Date(), zone);
}

export const mondayOf = (date: LocalDate) => addDays(date, 1 - weekdayOf(date));

/** The seven dates of the week that holds this one. Counted on the calendar, never in hours. */
export const weekOf = (date: LocalDate) =>
  WEEKDAYS.map((_, index) => addDays(mondayOf(date), index));

/** "Monday 19 October 2026". From the date's own digits, so that no zone can move it. */
export function longDate(date: LocalDate, withYear = true): string {
  const [year, month, day] = date.split('-').map(Number);
  const text = `${WEEKDAYS[weekdayOf(date) - 1]} ${day} ${MONTHS[(month ?? 1) - 1]}`;
  return withYear ? `${text} ${year}` : text;
}

/** The zone this computer shows times in. */
export const browserZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;
