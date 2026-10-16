import type { Db, Prisma } from '@wardline/db';
import { localDateAt, type LocalDate } from '@wardline/time';
import { notFound } from '../../platform/problem';
import { fromDbDate, toDbDate } from './columns';

// What Scheduling needs to know about clinics and staff. These tables belong to Clinics, so
// every such read is in this file and nowhere else in the module. They become calls to the
// clinics service once it has merged (#7). It has to offer: a clinic's zone, display names for
// a list of staff IDs, and the clinics where a person holds a role on or after a date.

export interface ClinicZone {
  id: string;
  timeZone: string;
}

/** The IANA zones of these clinics. Unknown clinics are left out. */
export function zonesOf(db: Db, clinicIds: readonly string[]): Promise<ClinicZone[]> {
  return db.clinic.findMany({
    where: { id: { in: [...clinicIds] } },
    select: { id: true, timeZone: true },
    orderBy: { id: 'asc' },
  });
}

/** The clinic's IANA time zone. Fails with 404 for an unknown clinic. */
export async function zoneOf(db: Db, clinicId: string): Promise<string> {
  const [clinic] = await zonesOf(db, [clinicId]);
  if (!clinic) throw notFound('clinic');
  return clinic.timeZone;
}

/** Today's date on the clinic's own calendar. Fails with 404 for an unknown clinic. */
export async function todayAt(db: Db, clinicId: string, now = new Date()): Promise<LocalDate> {
  return localDateAt(now, await zoneOf(db, clinicId));
}

/**
 * An active staff member, with the roles they hold today or will hold later. Each role's last
 * day is read on its own clinic's calendar. Answers null for someone unknown or who has left.
 */
export async function staffMember(db: Db, staffMemberId: string, now = new Date()) {
  const found = await db.staffMember.findFirst({
    where: { id: staffMemberId, status: 'active' },
    select: {
      displayName: true,
      assignments: {
        select: {
          clinicId: true,
          role: true,
          endsOn: true,
          clinic: { select: { timeZone: true } },
        },
      },
    },
  });
  if (!found) return null;
  const roles = found.assignments
    .filter(
      ({ endsOn, clinic }) => !endsOn || fromDbDate(endsOn) >= localDateAt(now, clinic.timeZone),
    )
    .map(({ clinicId, role }) => ({ clinicId, role }));
  return { displayName: found.displayName, roles };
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

/**
 * The clinics where a staff member holds a role today or will hold one later. Each role's
 * last day is read on its own clinic's calendar.
 */
export async function clinicsOf(
  db: Db,
  staffMemberId: string,
  now = new Date(),
): Promise<string[]> {
  const assignments = await db.staffAssignment.findMany({
    where: { staffMemberId, staffMember: { status: 'active' } },
    select: { clinicId: true, endsOn: true, clinic: { select: { timeZone: true } } },
  });
  const current = assignments.filter(
    ({ endsOn, clinic }) => !endsOn || fromDbDate(endsOn) >= localDateAt(now, clinic.timeZone),
  );
  return [...new Set(current.map(({ clinicId }) => clinicId))];
}

/** Whether the staff member is active and holds a role at the clinic, today or later. */
export async function holdsRoleAt(
  db: Db,
  staffMemberId: string,
  clinicId: string,
): Promise<boolean> {
  const found = await db.staffMember.findFirst({
    where: { id: staffMemberId, ...worksAt(clinicId, await todayAt(db, clinicId)) },
    select: { id: true },
  });
  return found !== null;
}
