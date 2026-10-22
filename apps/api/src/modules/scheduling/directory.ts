import { Injectable } from '@nestjs/common';
import type { Db, Prisma } from '@wardline/db';
import { localDateAt, type LocalDate } from '@wardline/time';
import type { TenantContext } from '../../platform/context';
import { notFound } from '../../platform/problem';
import { ClinicsService, StaffService, type ClinicZone } from '../clinics';
import { CLINICAL, covers, notOver, type ClinicalPeriod } from './clinical';

/**
 * What Scheduling needs to know about clinics and staff (WL-27). Those tables belong to
 * Clinics, so every question goes to its services, and this class is the one place in the
 * module that asks. It adds Scheduling's own rule: which roles can be booked, and on which days.
 */
@Injectable()
export class Directory {
  constructor(
    private readonly clinics: ClinicsService,
    private readonly staff: StaffService,
  ) {}

  /** The IANA zones of these clinics. Unknown clinics are left out. */
  zonesOf(ctx: TenantContext, db: Db, clinicIds: readonly string[]): Promise<ClinicZone[]> {
    return this.clinics.zonesOf(ctx, db, clinicIds);
  }

  /** The clinic's IANA time zone. Fails with 404 for an unknown clinic. */
  async zoneOf(ctx: TenantContext, db: Db, clinicId: string): Promise<string> {
    const [clinic] = await this.clinics.zonesOf(ctx, db, [clinicId]);
    if (!clinic) throw notFound('clinic');
    return clinic.timeZone;
  }

  /** The names staff are shown by, by staff member ID. */
  namesOf(ctx: TenantContext, db: Db, staffMemberIds: readonly string[]) {
    return this.staff.namesOf(ctx, db, staffMemberIds);
  }

  /**
   * An active staff member, with the roles they hold today or will hold later. Answers null
   * for someone unknown or who has left.
   */
  openRolesOf(ctx: TenantContext, db: Db, staffMemberId: string) {
    return this.staff.openRolesOf(ctx, db, staffMemberId);
  }

  /** The clinics where a staff member is a physician or a nurse, today or later. */
  async clinicsOf(ctx: TenantContext, db: Db, staffMemberId: string): Promise<string[]> {
    const person = await this.staff.openRolesOf(ctx, db, staffMemberId);
    const clinical = (person?.roles ?? []).filter(({ role }) => CLINICAL.includes(role));
    return [...new Set(clinical.map(({ clinicId }) => clinicId))];
  }

  /**
   * When each active staff member is a physician or a nurse at the clinic, by staff member ID.
   * Someone with no such role there, or who has left, is not in the answer.
   */
  async clinicalPeriods(
    ctx: TenantContext,
    db: Db,
    clinicId: string,
    staffMemberIds?: readonly string[],
  ): Promise<Map<string, ClinicalPeriod[]>> {
    const held = await this.staff.rolesAt(ctx, db, clinicId, staffMemberIds);
    const periods = new Map<string, ClinicalPeriod[]>();
    for (const [staffMemberId, roles] of held) {
      const clinical = roles.filter(({ role }) => CLINICAL.includes(role));
      if (clinical.length === 0) continue;
      periods.set(
        staffMemberId,
        clinical.map(({ startsOn, endsOn }) => ({ startsOn, endsOn })),
      );
    }
    return periods;
  }

  /**
   * Whether the provider can be booked at the clinic on that local date: they are a physician
   * or a nurse there on the day. Slot search and booking both ask this, so that they agree.
   */
  async isBookable(
    ctx: TenantContext,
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
    const periods = await this.clinicalPeriods(ctx, db, clinicId, [provider.staffMemberId]);
    return covers(periods.get(provider.staffMemberId), date);
  }

  /**
   * The staff who can be given hours at the clinic: a clinical role there that is running or
   * still to come, so that hours can be entered before someone's first day. Fails with 404 for
   * an unknown clinic.
   */
  async clinicalStaffAt(ctx: TenantContext, db: Db, clinicId: string): Promise<string[]> {
    const today = localDateAt(new Date(), await this.zoneOf(ctx, db, clinicId));
    const periods = await this.clinicalPeriods(ctx, db, clinicId);
    return [...periods].filter(([, held]) => notOver(held, today)).map(([id]) => id);
  }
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
