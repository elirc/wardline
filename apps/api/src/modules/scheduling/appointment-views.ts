import type { Appointment, ScheduledAppointment } from '@wardline/contracts';
import type { Prisma } from '@wardline/db';
import type { AppointmentEvent } from '@wardline/events';
import { localDateAt, localTimeAt } from '@wardline/time';
import { PATIENT_LABEL } from './directory';

/** What is loaded beside an appointment to show it. */
export const APPOINTMENT_PARTS = {
  type: { select: { id: true, name: true, minutes: true, patientBookable: true } },
  patient: { select: PATIENT_LABEL },
  clinic: { select: { timeZone: true } },
} satisfies Prisma.AppointmentInclude;

export type AppointmentRow = Prisma.AppointmentGetPayload<{ include: typeof APPOINTMENT_PARTS }>;

/** One line of a schedule. Fields are named one by one, so a new column is not shown by accident. */
export function toScheduled(row: AppointmentRow): ScheduledAppointment {
  const { timeZone } = row.clinic;
  return {
    id: row.id,
    clinicId: row.clinicId,
    timeZone,
    providerId: row.providerId,
    type: { id: row.type.id, name: row.type.name, minutes: row.type.minutes },
    patient: {
      id: row.patient.id,
      name: `${row.patient.givenName} ${row.patient.familyName}`,
      recordNumber: row.patient.recordNumber,
    },
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    localDate: localDateAt(row.startsAt, timeZone),
    localTime: localTimeAt(row.startsAt, timeZone),
    status: row.status,
    source: row.source,
    version: row.version,
  };
}

export const toAppointment = (row: AppointmentRow): Appointment => ({
  ...toScheduled(row),
  rescheduledFromId: row.rescheduledFromId,
  cancelledReason: row.cancelledReason,
});

type Placed = Pick<
  AppointmentRow,
  'id' | 'patientId' | 'clinicId' | 'providerId' | 'startsAt' | 'endsAt'
>;

/** What an event says about an appointment: IDs and times, and nothing about the patient. */
export const toEvent = (row: Placed): AppointmentEvent => ({
  appointmentId: row.id,
  patientId: row.patientId,
  clinicId: row.clinicId,
  providerId: row.providerId,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
});
