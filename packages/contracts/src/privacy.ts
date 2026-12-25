import { z } from 'zod';
import { id, instant, page, pageQuery, problem } from './common';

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

// GET /break-glass and POST /break-glass/:id/review

/**
 * How long the admins of the patient's clinics have a grant to themselves. After that it is
 * overdue, and any clinic admin of the clinic group may review it.
 */
export const BREAK_GLASS_REVIEW_DAYS = 3;

export const breakGlassReviewOutcome = z.enum(['justified', 'unjustified']);
export type BreakGlassReviewOutcome = z.infer<typeof breakGlassReviewOutcome>;

/** A grant as the admins of the patient's clinics see it. The review is empty until made. */
export const breakGlassGrantForReview = breakGlassGrant.extend({
  /** The clinician who opened it. */
  accountId: id,
  reasonText: z.string(),
  /** Not reviewed within `BREAK_GLASS_REVIEW_DAYS`. Every clinic admin of the group sees it. */
  overdue: z.boolean(),
  reviewedBy: id.nullable(),
  reviewedAt: instant.nullable(),
  reviewOutcome: breakGlassReviewOutcome.nullable(),
  reviewNote: z.string().nullable(),
});
export type BreakGlassGrantForReview = z.infer<typeof breakGlassGrantForReview>;

export const breakGlassListQuery = z.object({
  /**
   * `pending` grants wait for a review, and `overdue` ones have waited too long. Newest first
   * in every case.
   */
  status: z.enum(['pending', 'overdue', 'reviewed', 'all']).default('pending'),
  ...pageQuery.shape,
});
export type BreakGlassListQuery = z.infer<typeof breakGlassListQuery>;

export const breakGlassListResponse = page(breakGlassGrantForReview);

export const reviewBreakGlassRequest = z
  .object({
    outcome: breakGlassReviewOutcome,
    note: z.string().trim().min(1).max(1000).optional(),
  })
  .refine((body) => body.outcome === 'justified' || body.note !== undefined, {
    message: 'Say why the access was not justified',
    path: ['note'],
  });
export type ReviewBreakGlassRequest = z.infer<typeof reviewBreakGlassRequest>;

// GET /audit-events

/** The longest period one search may cover. */
export const AUDIT_SEARCH_MAX_DAYS = 92;
/** What a search covers when `from` is left out, counted back from `to`. */
export const AUDIT_SEARCH_DEFAULT_DAYS = 30;

export const auditOutcome = z.enum(['allowed', 'denied']);
export type AuditOutcome = z.infer<typeof auditOutcome>;

/**
 * Entries about one patient, or made by one account. Give exactly one of the two. `from` is
 * included and `to` is not. `to` is now when left out, and `from` is 30 days before `to`.
 */
export const auditEventSearchQuery = z
  .object({
    patientId: id.optional(),
    actorId: id.optional(),
    from: instant.optional(),
    to: instant.optional(),
    outcome: auditOutcome.optional(),
    ...pageQuery.shape,
  })
  .refine((query) => (query.patientId === undefined) !== (query.actorId === undefined), {
    message: 'Give a patient or an account, and not both',
    path: ['patientId'],
  });
export type AuditEventSearchQuery = z.infer<typeof auditEventSearchQuery>;

/**
 * One entry of the audit log. Patients, accounts and rows appear as IDs for every reader. A
 * screen that shows a name asks the patient routes for it, which checks and records that read.
 */
export const auditEvent = z.object({
  id,
  occurredAt: instant,
  /** Empty when the system acted by itself. */
  actorAccountId: id.nullable(),
  actorKind: z.string(),
  actorRoles: z.array(z.string()),
  clinicId: id.nullable(),
  patientId: id.nullable(),
  /** A permission name, such as `patient:read`. */
  action: z.string(),
  resourceType: z.string(),
  resourceId: id.nullable(),
  resourceIds: z.array(id),
  /** Names of field groups shown or changed. Never values. */
  fieldGroups: z.array(z.string()),
  /** The grant that a read relied on, or that was open when something was refused. */
  breakGlassGrantId: id.nullable(),
  /** The consent to share across the group that a read relied on. */
  consentId: id.nullable(),
  outcome: auditOutcome,
  requestId: z.string().nullable(),
  /**
   * Codes and IDs that say what a change did, for the few actions that need it, such as
   * `{ change: 'given', role: 'nurse', clinicId }` for `staff:manage`. Never free text.
   */
  detail: z.record(z.string(), z.string()).nullable(),
});
export type AuditEvent = z.infer<typeof auditEvent>;

/** Newest first. */
export const auditEventSearchResponse = page(auditEvent);
