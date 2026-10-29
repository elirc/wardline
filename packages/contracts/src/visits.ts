import { z } from 'zod';
import { id, instant, page, pageQuery } from './common';

/**
 * Visits: what happened at the clinic. A physician or a nurse opens one from a checked-in
 * appointment, and a physician completes it. Checking in is Scheduling's route,
 * `POST /appointments/:id/check-in`, and answers with the appointment.
 */

/** Codes that screens act on. The status is in the name of each group. */
export const visitProblem = {
  /** 409: the visit changed since it was read. Read it again. */
  outdatedVersion: 'outdated-version',
  /** 409: the visit is already completed, with other service codes than these. */
  alreadyCompleted: 'visit-already-completed',
  /** 422: the appointment is not checked in, so no visit can be opened from it. */
  notCheckedIn: 'appointment-not-checked-in',
  /** 422: completing needs a signed note, and the visit has none. */
  noSignedNote: 'visit-note-not-signed',
  /** 409: another module asked to attach to the visit, and it is no longer open. */
  notOpen: 'visit-not-open',
} as const;

export const visitStatus = z.enum(['open', 'completed']);
export type VisitStatus = z.infer<typeof visitStatus>;

export const MAX_SERVICE_CODES = 50;

/**
 * One service of a visit. Codes are Wardline's own, and are stored in upper case as they were
 * sent. Nothing here checks them against the price list, which is Billing's.
 */
export const serviceCodeLine = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/, 'Use up to 20 letters, digits, dots and dashes'),
  quantity: z.number().int().min(1).max(999),
});
export type ServiceCodeLine = z.infer<typeof serviceCodeLine>;

/**
 * What `visit:read` covers: when, where, with whom, the status and the service codes. Notes
 * are not part of it, and have their own routes and permission.
 */
export const visit = z.object({
  id,
  appointmentId: id,
  patientId: id,
  clinicId: id,
  providerId: id,
  status: visitStatus,
  openedAt: instant,
  completedAt: instant.nullable(),
  /** Empty until the visit is completed. */
  serviceCodes: z.array(serviceCodeLine),
  /** Send it back when completing. An outdated one gets a 409 `outdated-version`. */
  version: z.number().int(),
});
export type Visit = z.infer<typeof visit>;

/**
 * POST /visits. Opens the visit of a checked-in appointment. A second call answers with the
 * visit that exists, whoever opened it.
 */
export const openVisit = z.object({ appointmentId: id });
export type OpenVisit = z.infer<typeof openVisit>;

/**
 * POST /visits/:id/complete. Needs one signed note. Each code once: more of the same service
 * is a higher quantity. A repeat with the same codes answers with the completed visit and
 * changes nothing.
 */
export const completeVisit = z.object({
  version: z.number().int(),
  serviceCodes: z
    .array(serviceCodeLine)
    .max(MAX_SERVICE_CODES)
    .refine((lines) => new Set(lines.map((line) => line.code)).size === lines.length, {
      message: 'Name each code once, and give a quantity',
    }),
});
export type CompleteVisit = z.infer<typeof completeVisit>;

/** GET /patients/:id/visits, newest first. */
export const patientVisitsQuery = pageQuery;
export const patientVisits = page(visit);
export type PatientVisits = z.infer<typeof patientVisits>;

/**
 * GET /appointments/:id/visit, for whoever may read the appointment: whether the patient is
 * being seen or has been. 404 `visit-not-found` while nobody has opened a visit.
 */
export const appointmentVisit = visit.pick({
  id: true,
  appointmentId: true,
  status: true,
  openedAt: true,
  completedAt: true,
});
export type AppointmentVisit = z.infer<typeof appointmentVisit>;
