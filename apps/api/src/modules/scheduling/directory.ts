import type { Db, Prisma } from '@wardline/db';
import { localDateAt, type LocalDate } from '@wardline/time';
import { notFound } from '../../platform/problem';

// What Scheduling needs to know about clinics and staff. These tables belong to Clinics, so
// the reads are kept in this one file, to be replaced by calls to its service.

/** A `date` column holds a calendar date, which Prisma passes as midnight UTC. */
export const toDbDate = (date: LocalDate) => new Date(`${date}T00:00:00Z`);
export const fromDbDate = (value: Date): LocalDate => value.toISOString().slice(0, 10);

/** Today's date on the clinic's own calendar. Fails with 404 for an unknown clinic. */
export async function todayAt(db: Db, clinicId: string, now = new Date()): Promise<LocalDate> {
  const clinic = await db.clinic.findUnique({
    where: { id: clinicId },
    select: { timeZone: true },
  });
  if (!clinic) throw notFound('clinic');
  return localDateAt(now, clinic.timeZone);
}

/** Staff who are active and hold a role at the clinic on that date or later. */
export function worksAt(clinicId: string, from: LocalDate): Prisma.StaffMemberWhereInput {
  return {
    status: 'active',
    assignments: {
      some: { clinicId, OR: [{ endsOn: null }, { endsOn: { gte: toDbDate(from) } }] },
    },
  };
}
