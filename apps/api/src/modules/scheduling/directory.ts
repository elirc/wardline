import type { Db, Prisma } from '@wardline/db';
import { localDateAt, type LocalDate } from '@wardline/time';
import { notFound } from '../../platform/problem';
import { fromDbDate } from './columns';

// What Scheduling needs to know about clinics and staff. These tables belong to Clinics, so
// every such read is in this file and nowhere else in the module. They become calls to the
// clinics service once it has merged (#7). It has to offer: a clinic's zone, display names for
// a list of staff IDs, and the dates of the roles that people hold at a clinic.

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

/** The roles that see patients. Only someone who holds one at a clinic can be booked there. */
const CLINICAL = ['physician', 'nurse'] as const;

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
const notOver = (periods: readonly ClinicalPeriod[] | undefined, date: LocalDate) =>
  (periods ?? []).some(({ endsOn }) => endsOn === null || date <= endsOn);

/**
 * When each active staff member is a physician or a nurse at the clinic, by staff member ID.
 * Someone with no such role there, or who has left, is not in the answer.
 */
export async function clinicalPeriods(
  db: Db,
  clinicId: string,
  staffMemberIds?: readonly string[],
): Promise<Map<string, ClinicalPeriod[]>> {
  const rows = await db.staffAssignment.findMany({
    where: {
      clinicId,
      role: { in: [...CLINICAL] },
      staffMember: { status: 'active' },
      ...(staffMemberIds && { staffMemberId: { in: [...staffMemberIds] } }),
    },
    select: { staffMemberId: true, startsOn: true, endsOn: true },
  });
  const periods = new Map<string, ClinicalPeriod[]>();
  for (const { staffMemberId, startsOn, endsOn } of rows) {
    const period = { startsOn: fromDbDate(startsOn), endsOn: endsOn && fromDbDate(endsOn) };
    periods.set(staffMemberId, [...(periods.get(staffMemberId) ?? []), period]);
  }
  return periods;
}

/**
 * Whether the provider can be booked at the clinic on that local date: they are a physician or
 * a nurse there on the day. Slot search and booking both ask this, so that they agree.
 */
export async function isBookable(
  db: Db,
  providerId: string,
  clinicId: string,
  date: LocalDate,
): Promise<boolean> {
  const provider = await db.provider.findUnique({
    where: { id: providerId },
    select: { staffMemberId: true },
  });
  if (!provider) return false;
  const periods = await clinicalPeriods(db, clinicId, [provider.staffMemberId]);
  return covers(periods.get(provider.staffMemberId), date);
}

/**
 * The staff who can be given hours at the clinic: a clinical role there that is running or
 * still to come, so that hours can be entered before someone's first day. Fails with 404 for
 * an unknown clinic.
 */
export async function clinicalStaffAt(db: Db, clinicId: string): Promise<string[]> {
  const today = await todayAt(db, clinicId);
  const periods = await clinicalPeriods(db, clinicId);
  return [...periods].filter(([, held]) => notOver(held, today)).map(([id]) => id);
}

/**
 * The clinics where a staff member is a physician or a nurse, today or later. Each role's
 * last day is read on its own clinic's calendar.
 */
export async function clinicsOf(
  db: Db,
  staffMemberId: string,
  now = new Date(),
): Promise<string[]> {
  const assignments = await db.staffAssignment.findMany({
    where: { staffMemberId, role: { in: [...CLINICAL] }, staffMember: { status: 'active' } },
    select: { clinicId: true, endsOn: true, clinic: { select: { timeZone: true } } },
  });
  const current = assignments.filter(
    ({ endsOn, clinic }) => !endsOn || fromDbDate(endsOn) >= localDateAt(now, clinic.timeZone),
  );
  return [...new Set(current.map(({ clinicId }) => clinicId))];
}

// The same goes for patients, which belong to Records. Whether somebody may reach a patient
// is always asked of PatientAccess. What is read here is the little a schedule shows.

/** What a schedule shows of a patient: the name and the record number. */
export const PATIENT_LABEL = {
  id: true,
  givenName: true,
  familyName: true,
  recordNumber: true,
} satisfies Prisma.PatientSelect;

/** Whether a patient can be given appointments at a clinic. Null for an unknown patient. */
export async function bookableAt(
  db: Db,
  clinicGroupId: string,
  patientId: string,
  clinicId: string,
): Promise<{ active: boolean; registered: boolean } | null> {
  const patient = await db.patient.findFirst({
    where: { id: patientId, clinicGroupId },
    select: {
      status: true,
      mergedIntoId: true,
      clinics: { where: { clinicId }, select: { id: true } },
    },
  });
  if (!patient) return null;
  return {
    // A merged record is a duplicate. Its appointments belong on the record that survives.
    active: patient.status === 'active' && patient.mergedIntoId === null,
    registered: patient.clinics.length > 0,
  };
}
