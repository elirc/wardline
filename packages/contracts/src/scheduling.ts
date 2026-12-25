import { z } from 'zod';
import { id, instant, localDate, localTime, page, pageQuery } from './common';

/**
 * Scheduling, under /api/v1. Moments are ISO strings in UTC. Local dates and times are those
 * on a clinic's clocks. Every answer that carries them names that clinic's zone: in `timeZone`
 * beside them, or for hours at several clinics in `clinics`.
 */

/** Codes that screens act on. The status is in the name of each group. */
export const schedulingProblem = {
  /** 409: somebody else took the last place while this request was on its way. */
  slotTaken: 'slot-taken',
  /** 409: the appointment is not in a state that allows this change. */
  invalidTransition: 'invalid-transition',
  /** 409: the row changed since it was read. Read it again. */
  versionConflict: 'version-conflict',
  /** 409: the staff member can already be booked. */
  alreadyAProvider: 'already-a-provider',
  /** 409: another appointment type in the group already has this name. */
  nameTaken: 'appointment-type-name-taken',
  /** 409: this Idempotency-Key already booked something else. Use a new key for a new booking. */
  keyReused: 'idempotency-key-reused',
  /** 422: the time is in the past, inside an exception or outside the provider's hours. */
  outsideAvailability: 'outside-availability',
  /** 422: the staff member is neither a physician nor a nurse at a clinic the caller runs. */
  notAClinician: 'not-a-clinician',
  /** 422: the provider holds no role at this clinic. */
  providerNotAtClinic: 'provider-not-at-clinic',
  /** 422: the patient is not registered at the clinic of the appointment. */
  patientNotAtClinic: 'patient-not-at-clinic',
  /** 422: the patient's record is inactive, or was merged into another. */
  patientNotActive: 'patient-not-active',
  /** 422: patients cannot book this type themselves. */
  notBookableOnline: 'not-bookable-online',
  /** 422: the exception has already ended. */
  exceptionInThePast: 'exception-in-the-past',
  /** 422: a no-show cannot be recorded before the appointment starts. */
  notStartedYet: 'not-started-yet',
  /** 409: the patient already waits for this type at this clinic. */
  alreadyWaiting: 'already-waiting',
  /** 409: the offer was answered before, was withdrawn, or has run out. */
  offerNotOpen: 'offer-not-open',
} as const;

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS;

/** Checks a range of local dates, both included, of at most `days` days. */
const atMostDays =
  (days: number) => (range: { from: string; to: string }, issues: z.RefinementCtx) => {
    const length = daysBetween(range.from, range.to) + 1;
    if (length < 1) {
      issues.addIssue({ code: 'custom', path: ['to'], message: 'Ends before it starts' });
    }
    if (length > days) {
      issues.addIssue({ code: 'custom', path: ['to'], message: `Ask for at most ${days} days` });
    }
  };

// Providers

/** A staff member who can be booked. */
export const provider = z.object({
  id,
  staffMemberId: id,
  /** How the person is addressed on screens, such as "Dr Hale". */
  displayName: z.string(),
});
export type Provider = z.infer<typeof provider>;

/** GET /providers?clinicId= lists the providers who work at one clinic, by name. */
export const providersQuery = z.object({ clinicId: id });
export type ProvidersQuery = z.infer<typeof providersQuery>;
export const providerList = z.object({ items: z.array(provider) });
export type ProviderList = z.infer<typeof providerList>;

/**
 * POST /providers makes a staff member bookable. Answers 201 with the provider. The person
 * must be a physician or a nurse at a clinic where the caller is an admin.
 */
export const createProvider = z.object({ staffMemberId: id });
export type CreateProvider = z.infer<typeof createProvider>;

// Availability

/** 1 is Monday and 7 is Sunday. */
export const weekday = z.number().int().min(1).max(7);

const onTheGrid = (time: string) => Number(time.slice(3)) % 5 === 0;
const GRID = 'Use a multiple of five minutes';

/** When a block starts. Slots are counted from here, so it is on the five-minute grid. */
export const blockStart = localTime.refine(onTheGrid, GRID);
/**
 * When a block ends. "24:00" is midnight at the end of the day. A block does not run past it:
 * hours after midnight are a block on the next weekday.
 */
export const blockEnd = z
  .string()
  .regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, 'Use HH:MM, or 24:00 for midnight')
  .refine(onTheGrid, GRID);

export const MAX_CAPACITY = 50;
export const MAX_BLOCKS_PER_WEEKDAY = 12;

export const availabilityBlockInput = z
  .object({
    startsLocal: blockStart,
    endsLocal: blockEnd,
    /** How many patients one slot takes. Usually 1. A vaccination session might be 4. */
    capacity: z.number().int().min(1).max(MAX_CAPACITY),
    /** The first local date the block applies to. */
    validFrom: localDate,
    /** The last local date it applies to. Left out or null while it is open-ended. */
    validTo: localDate.nullish(),
  })
  .superRefine((block, issues) => {
    if (block.endsLocal <= block.startsLocal) {
      issues.addIssue({ code: 'custom', path: ['endsLocal'], message: 'Ends before it starts' });
    }
    if (block.validTo && block.validTo < block.validFrom) {
      issues.addIssue({ code: 'custom', path: ['validTo'], message: 'Ends before it starts' });
    }
  });
export type AvailabilityBlockInput = z.infer<typeof availabilityBlockInput>;

type BlockSpan = Pick<
  AvailabilityBlockInput,
  'startsLocal' | 'endsLocal' | 'validFrom' | 'validTo'
>;

/** Whether two blocks on the same weekday share a moment on a date when both are valid. */
export function blocksOverlap(a: BlockSpan, b: BlockSpan): boolean {
  const sameHours = a.startsLocal < b.endsLocal && b.startsLocal < a.endsLocal;
  const sameDates =
    (!b.validTo || a.validFrom <= b.validTo) && (!a.validTo || b.validFrom <= a.validTo);
  return sameHours && sameDates;
}

/**
 * PUT /providers/:id/availability replaces every block of one weekday at one clinic. An empty
 * list clears the day. Blocks may share hours only if their dates do not meet, which is how a
 * change of hours from a given date is written.
 *
 * `version` is the one that came with the hours being edited. If anyone has changed this
 * provider's hours since, the answer is 409 `version-conflict` and nothing is replaced.
 */
export const replaceAvailability = z
  .object({
    version: z.number().int(),
    clinicId: id,
    weekday,
    blocks: z.array(availabilityBlockInput).max(MAX_BLOCKS_PER_WEEKDAY),
  })
  .superRefine(({ blocks }, issues) => {
    blocks.forEach((block, index) => {
      if (blocks.slice(0, index).some((earlier) => blocksOverlap(earlier, block))) {
        issues.addIssue({
          code: 'custom',
          path: ['blocks', index],
          message: 'Overlaps another block on this day',
        });
      }
    });
  });
export type ReplaceAvailability = z.infer<typeof replaceAvailability>;

export const availabilityBlock = z.object({
  id,
  clinicId: id,
  weekday,
  startsLocal: blockStart,
  endsLocal: blockEnd,
  capacity: z.number().int(),
  validFrom: localDate,
  validTo: localDate.nullable(),
});
export type AvailabilityBlock = z.infer<typeof availabilityBlock>;

/** A stretch of time when the provider is away. No slots are offered inside it. */
export const availabilityException = z.object({
  id,
  providerId: id,
  /** The clinic it was entered at. */
  clinicId: id,
  /** Whether the provider is away from every clinic, or only from that one. */
  allClinics: z.boolean(),
  startsAt: instant,
  endsAt: instant,
  reason: z.string(),
});
export type AvailabilityException = z.infer<typeof availabilityException>;

/** GET /providers/:id/availability, at one clinic or at every clinic the caller may see. */
export const availabilityQuery = z.object({ clinicId: id.optional() });
export type AvailabilityQuery = z.infer<typeof availabilityQuery>;

export const providerAvailability = z.object({
  providerId: id,
  /** Goes up with every change of this provider's hours, at any clinic. Send it back with PUT. */
  version: z.number().int(),
  /** The clinics in this answer and their IANA zones, which each block's times are in. */
  clinics: z.array(z.object({ id, timeZone: z.string() })),
  /** Ordered by clinic, weekday and start. */
  blocks: z.array(availabilityBlock),
  /**
   * Exceptions that have not ended yet, soonest first: those entered at these clinics, and
   * those for all clinics. Staff only: patients and service clients
   * see the hours, and not when or why a provider is away.
   */
  exceptions: z.array(availabilityException).optional(),
});
export type ProviderAvailability = z.infer<typeof providerAvailability>;

/**
 * POST /providers/:id/exceptions. With `allClinics`, the provider is away everywhere, which
 * needs the right to change their hours at every clinic where they work. Providers have it
 * for themselves.
 */
export const createException = z
  .object({
    clinicId: id,
    allClinics: z.boolean().default(false),
    startsAt: instant,
    endsAt: instant,
    /** For colleagues, such as "Training day". Not for anything about a patient. */
    reason: z.string().trim().min(1).max(200),
  })
  .superRefine((exception, issues) => {
    if (Date.parse(exception.endsAt) <= Date.parse(exception.startsAt)) {
      issues.addIssue({ code: 'custom', path: ['endsAt'], message: 'Ends before it starts' });
    }
  });
export type CreateException = z.infer<typeof createException>;

// Appointment types

export const appointmentType = z.object({
  id,
  name: z.string(),
  minutes: z.number().int(),
  /** Whether patients can book it themselves in the portal. */
  patientBookable: z.boolean(),
  version: z.number().int(),
});
export type AppointmentType = z.infer<typeof appointmentType>;
export const appointmentTypeList = z.object({ items: z.array(appointmentType) });
export type AppointmentTypeList = z.infer<typeof appointmentTypeList>;

const typeName = z.string().trim().min(1).max(80);
/** Slots start on a five-minute grid, so lengths stay on it too. */
const typeMinutes = z.number().int().min(5).max(480).multipleOf(5);

/** POST /appointment-types */
export const createAppointmentType = z.object({
  name: typeName,
  minutes: typeMinutes,
  patientBookable: z.boolean().default(false),
});
export type CreateAppointmentType = z.infer<typeof createAppointmentType>;

/** PATCH /appointment-types/:id changes the fields that are sent. */
export const updateAppointmentType = z.object({
  version: z.number().int(),
  name: typeName.optional(),
  minutes: typeMinutes.optional(),
  patientBookable: z.boolean().optional(),
});
export type UpdateAppointmentType = z.infer<typeof updateAppointmentType>;

// Slots

export const MAX_SLOT_DAYS = 14;

/** GET /slots, for one appointment type at one clinic, with any provider or a chosen one. */
export const slotsQuery = z
  .object({ clinicId: id, typeId: id, providerId: id.optional(), from: localDate, to: localDate })
  .superRefine(atMostDays(MAX_SLOT_DAYS));
export type SlotsQuery = z.infer<typeof slotsQuery>;

export const slot = z.object({
  providerId: id,
  startsAt: instant,
  endsAt: instant,
  localDate,
  localTime,
  /** Never 0: a full slot is not listed. */
  placesLeft: z.number().int().min(1),
});
export type Slot = z.infer<typeof slot>;

export const slotList = z.object({
  /** The clinic's IANA zone, which `localDate` and `localTime` are in. */
  timeZone: z.string(),
  /** Ordered by start, then by provider. */
  items: z.array(slot),
});
export type SlotList = z.infer<typeof slotList>;

// Appointments

export const appointmentStatus = z.enum([
  'booked',
  'confirmed',
  'checked_in',
  'completed',
  'cancelled',
  'no_show',
]);
export type AppointmentStatus = z.infer<typeof appointmentStatus>;

/** What the schedule shows. It never carries notes or the reason for a cancellation. */
export const scheduledAppointment = z.object({
  id,
  clinicId: id,
  /** The clinic's IANA zone, which `localDate` and `localTime` are in. */
  timeZone: z.string(),
  providerId: id,
  type: z.object({ id, name: z.string(), minutes: z.number().int() }),
  patient: z.object({ id, name: z.string(), recordNumber: z.string() }),
  startsAt: instant,
  endsAt: instant,
  localDate,
  localTime,
  status: appointmentStatus,
  version: z.number().int(),
});
export type ScheduledAppointment = z.infer<typeof scheduledAppointment>;

export const MAX_SCHEDULE_DAYS = 7;

/** GET /appointments, for the day and week views. Dates are the clinic's. */
export const scheduleQuery = z
  .object({ clinicId: id, providerId: id.optional(), from: localDate, to: localDate })
  .superRefine(atMostDays(MAX_SCHEDULE_DAYS));
export type ScheduleQuery = z.infer<typeof scheduleQuery>;

export const schedule = z.object({
  timeZone: z.string(),
  /** Ordered by start. Cancelled appointments are included, so the day shows what changed. */
  items: z.array(scheduledAppointment),
});
export type Schedule = z.infer<typeof schedule>;

/** GET /appointments/:id */
export const appointment = scheduledAppointment.extend({
  /** The appointment this one replaced when it was moved. */
  rescheduledFromId: id.nullable(),
  cancelledReason: z.string().nullable(),
});
export type Appointment = z.infer<typeof appointment>;

/** GET /patients/:id/appointments, newest first. */
export const patientAppointmentsQuery = pageQuery;
export const patientAppointments = page(appointment);
export type PatientAppointments = z.infer<typeof patientAppointments>;

/**
 * POST /appointments, with an Idempotency-Key header of 1 to 200 printable characters. Answers
 * 201 with the appointment, 409 `slot-taken` or 422 `outside-availability`. The length comes
 * from the type, and the start is on the five-minute grid of the provider's hours.
 *
 * A repeat with the same key answers 201 with the appointment the first one made, as it is
 * now. The same key for a different booking answers 409 `idempotency-key-reused`.
 */
export const bookAppointment = z.object({
  patientId: id,
  clinicId: id,
  providerId: id,
  typeId: id,
  startsAt: instant,
});
export type BookAppointment = z.infer<typeof bookAppointment>;

/**
 * POST /appointments/:id/reschedule answers 201 with a new appointment that points at the old
 * one through `rescheduledFromId`. The old one is cancelled in the same step. The clinic, the
 * type and the length stay as they were, and the new one waits to be confirmed again.
 */
export const rescheduleAppointment = z.object({
  version: z.number().int(),
  providerId: id,
  startsAt: instant,
});
export type RescheduleAppointment = z.infer<typeof rescheduleAppointment>;

/** POST /appointments/:id/cancel */
export const cancelAppointment = z.object({
  version: z.number().int(),
  reason: z.string().trim().min(1).max(200),
});
export type CancelAppointment = z.infer<typeof cancelAppointment>;

// POST /appointments/:id/confirm and POST /appointments/:id/no-show take no body and answer
// with the appointment. Repeating one that has already happened changes nothing.

/**
 * The answer to POST /providers/:id/exceptions. Appointments already booked inside the
 * exception are listed so that somebody can move them. They are not cancelled.
 */
export const exceptionCreated = availabilityException.extend({
  appointments: z.array(scheduledAppointment),
});
export type ExceptionCreated = z.infer<typeof exceptionCreated>;

/**
 * POST /waitlist puts a patient on a clinic's waiting list for one appointment type. The
 * dates are the clinic's, both included: a slot that comes free on one of them can be offered.
 * Without a provider, any provider will do.
 */
export const joinWaitlist = z
  .object({
    patientId: id,
    clinicId: id,
    typeId: id,
    providerId: id.optional(),
    earliest: localDate,
    latest: localDate,
  })
  .refine(({ earliest, latest }) => earliest <= latest, {
    path: ['latest'],
    message: 'Must not be before the earliest date',
  });
export type JoinWaitlist = z.infer<typeof joinWaitlist>;

export const waitlistOfferStatus = z.enum([
  'offered',
  'accepted',
  'declined',
  'expired',
  /** The entry was taken off the list while the offer was open. */
  'withdrawn',
]);
export type WaitlistOfferStatus = z.infer<typeof waitlistOfferStatus>;

/** A slot that came free and is held out to one person on the list until `expiresAt`. */
export const waitlistOffer = z.object({
  id,
  entryId: id,
  clinicId: id,
  /** The clinic's IANA zone, which `localDate` and `localTime` are in. */
  timeZone: z.string(),
  providerId: id,
  startsAt: instant,
  endsAt: instant,
  localDate,
  localTime,
  expiresAt: instant,
  status: waitlistOfferStatus,
});
export type WaitlistOffer = z.infer<typeof waitlistOffer>;

export const waitlistEntry = z.object({
  id,
  clinicId: id,
  patient: z.object({ id, name: z.string(), recordNumber: z.string() }),
  typeId: id,
  providerId: id.nullable(),
  earliest: localDate,
  latest: localDate,
  /** The list is in this order: whoever has waited longest is offered a slot first. */
  createdAt: instant,
  /** The offer that waits for an answer, if there is one. */
  offer: waitlistOffer.nullable(),
});
export type WaitlistEntry = z.infer<typeof waitlistEntry>;

/** GET /waitlist. Staff see the clinic's list. A patient sees their own entries there. */
export const waitlistQuery = z.object({ clinicId: id });
export type WaitlistQuery = z.infer<typeof waitlistQuery>;

export const waitlist = z.object({ items: z.array(waitlistEntry) });
export type Waitlist = z.infer<typeof waitlist>;

// DELETE /waitlist/:id answers 204, and withdraws an offer that is still open.
// POST /waitlist-offers/:id/accept takes no body and answers 201 with the appointment.
// POST /waitlist-offers/:id/decline takes no body and answers with the offer.
