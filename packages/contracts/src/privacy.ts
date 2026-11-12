import { z } from 'zod';
import { id, instant, problem } from './common';

/** What a patient can agree to. `group_sharing` opens the record to the whole clinic group. */
export const consentKind = z.enum(['treatment', 'group_sharing', 'email', 'sms']);
export type ConsentKind = z.infer<typeof consentKind>;

export const consentStatus = z.enum(['given', 'withdrawn']);
export type ConsentStatus = z.infer<typeof consentStatus>;

/**
 * One statement by the patient. Records are only added. For each kind, the one that counts is
 * the newest `effectiveAt` that has passed, and of two with the same moment the one added last.
 * A kind with no such record is not given.
 */
export const consentRecord = z.object({
  id,
  kind: consentKind,
  status: consentStatus,
  effectiveAt: instant,
  note: z.string().nullable(),
  /** The account that recorded it. Empty when the system did. */
  recordedBy: id.nullable(),
  recordedAt: instant,
  /** Whether this is the record that counts for its kind right now. */
  current: z.boolean(),
});
export type ConsentRecord = z.infer<typeof consentRecord>;

// GET /patients/:id/consents

export const consentListQuery = z.object({
  /** `true` returns every record, newest first. Otherwise only the current one of each kind. */
  history: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});
export type ConsentListQuery = z.infer<typeof consentListQuery>;

export const consentListResponse = z.object({ items: z.array(consentRecord) });
export type ConsentListResponse = z.infer<typeof consentListResponse>;

// POST /patients/:id/consents

// ISO moments in UTC sort as text. Older than any paper form, and inside what the database keeps.
const EARLIEST_MOMENT = '1900-01-01T00:00:00Z';

export const recordConsentRequest = z.object({
  kind: consentKind,
  status: consentStatus,
  /**
   * When it starts to count. Leave it out to mean now: the server's clock then decides, and a
   * device whose clock runs fast cannot record a withdrawal that waits before it counts. Send
   * it for a form signed earlier, or for a change that is to begin later.
   */
  effectiveAt: instant
    .refine((moment) => moment >= EARLIEST_MOMENT, { message: 'Use a moment after 1900' })
    .optional(),
  note: z.string().trim().min(1).max(500).optional(),
});
export type RecordConsentRequest = z.infer<typeof recordConsentRequest>;

// POST /break-glass

/** Why a clinician needs a record they cannot normally open. The explanation is in the text. */
export const breakGlassReason = z.enum([
  'emergency',
  'covering_for_colleague',
  'patient_request',
  'other',
]);
export type BreakGlassReason = z.infer<typeof breakGlassReason>;

export const openBreakGlassRequest = z.object({
  patientId: id,
  reasonCode: breakGlassReason,
  reasonText: z.string().trim().min(20, 'Explain in at least 20 characters').max(1000),
});
export type OpenBreakGlassRequest = z.infer<typeof openBreakGlassRequest>;

/** Read access to one patient for the clinician who asked, until `expiresAt`. */
export const breakGlassGrant = z.object({
  id,
  patientId: id,
  reasonCode: breakGlassReason,
  grantedAt: instant,
  expiresAt: instant,
});
export type BreakGlassGrant = z.infer<typeof breakGlassGrant>;

/** 409: the clinician already has an open grant for this patient. It keeps its own end. */
export const breakGlassAlreadyOpenProblem = problem.extend({
  code: z.literal('break-glass-already-open'),
  grantId: id,
  expiresAt: instant,
});
export type BreakGlassAlreadyOpenProblem = z.infer<typeof breakGlassAlreadyOpenProblem>;
