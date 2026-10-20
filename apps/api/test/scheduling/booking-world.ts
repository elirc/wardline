import { randomUUID } from 'node:crypto';
import { addDays, localDateAt, toInstant, weekdayOf } from '@wardline/time';
import type { TenantContext, TestApp } from '../app';
import { asStaff, clinicGroup } from './world';

export const CHICAGO = 'America/Chicago';
export const APPOINTMENTS = '/api/v1/appointments';

/** The first Monday that is at least a week away at the clinic, so every slot is still to come. */
export function aMonday(): string {
  let date = addDays(localDateAt(new Date(), CHICAGO), 7);
  while (weekdayOf(date) !== 1) date = addDays(date, 1);
  return date;
}

/** The portal session of one patient. */
export const asThePatient = (patient: { id: string; clinicGroupId: string }): TenantContext => ({
  clinicGroupId: patient.clinicGroupId,
  actor: { kind: 'patient', accountId: randomUUID(), patientId: patient.id },
});

/**
 * The scheduling world with what a booking needs. Nora Quist is registered at the north
 * clinic, where Dr Abara works on Mondays from 09:00 to 17:00, one patient at a time. A
 * check-up takes 20 minutes, and patients can book it themselves.
 */
export async function bookingWorld(t: TestApp, hours: { capacity?: number } = {}) {
  const w = await clinicGroup(t.make);
  const patient = await t.make.patient(w.group, [w.north], {
    givenName: 'Nora',
    familyName: 'Quist',
  });
  const type = await t.make.appointmentType(w.group, {
    name: 'Check-up',
    minutes: 20,
    patientBookable: true,
  });
  await t.make.availability(w.provider, w.north, { weekday: 1, ...hours });
  const monday = aMonday();

  /** A nurse at the north clinic who can be booked too, with the same Monday hours. */
  const secondProvider = async () => {
    const nurse = await t.make.staff(w.group, [{ clinic: w.north, role: 'nurse' }]);
    const provider = await t.make.provider(nurse.staffMember);
    await t.make.availability(provider, w.north, { weekday: 1 });
    return provider;
  };

  /** Somebody at the front desk of the south clinic only. */
  const southDesk = async () => {
    const role = { clinic: w.south, role: 'front_desk' as const };
    return asStaff(await t.make.staff(w.group, [role]), role);
  };

  return {
    ...w,
    patient,
    type,
    monday,
    secondProvider,
    southDesk,
    /** Every role in the permissions matrix. The patient is Nora. */
    as: { ...w.as, patient: asThePatient(patient) },
    /** A moment on that Monday, or on another date, on the north clinic's clocks. */
    at: (time: string, date = monday) => toInstant(date, time, CHICAGO)!.toISOString(),
    /** The body of a booking for Nora with Dr Abara. */
    booking: (time: string, more: object = {}) => ({
      patientId: patient.id,
      clinicId: w.north.id,
      providerId: w.provider.id,
      typeId: type.id,
      startsAt: toInstant(monday, time, CHICAGO)!.toISOString(),
      ...more,
    }),
  };
}

export type BookingWorld = Awaited<ReturnType<typeof bookingWorld>>;
