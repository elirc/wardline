import { END_OF_DAY, type LocalDate, type LocalTime } from '@wardline/time';

// Local dates and times never pass through a time zone on their way to the database. Prisma
// carries a `date` as midnight UTC, and a `time` as that time on 1 January 1970.

export const toDbDate = (date: LocalDate) => new Date(`${date}T00:00:00Z`);
export const fromDbDate = (value: Date): LocalDate => value.toISOString().slice(0, 10);

export const toDbTime = (time: LocalTime) => new Date(`1970-01-01T${time}:00Z`);
export const fromDbTime = (value: Date): LocalTime => value.toISOString().slice(11, 16);

/** A `time` column has no 24:00 that Prisma can carry, so a block that ends at midnight stores 00:00. */
export const endToDbTime = (time: LocalTime) => toDbTime(time === END_OF_DAY ? '00:00' : time);
export const endFromDbTime = (value: Date): LocalTime => {
  const time = fromDbTime(value);
  return time === '00:00' ? END_OF_DAY : time;
};
