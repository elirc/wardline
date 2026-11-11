import { z } from 'zod';
import { cents, id, instant, localDate } from './common';

/**
 * Billing, under /api/v1. A completed visit becomes charges, one for each service code, and a
 * draft claim to the patient's primary policy on the day of the visit. Nobody types them in:
 * they appear a moment after the visit closes. Money is whole cents.
 */

/** Codes that screens act on. The status is in the name of each group. */
export const billingProblem = {
  /** 409: the charge or the claim changed since it was read. Read it again. */
  outdatedVersion: 'outdated-version',
  /** 409: only a draft can be submitted. */
  claimNotDraft: 'claim-not-draft',
  /** 409: only a rejected claim can be corrected. */
  claimNotRejected: 'claim-not-rejected',
  /** 409: the visit's claim has gone out, so its charges stay as they were sent. */
  claimSubmitted: 'claim-already-submitted',
  /** 409: a voided charge cannot be changed. */
  chargeVoided: 'charge-voided',
  /** 422: the claim has no lines left to bill. */
  claimEmpty: 'claim-empty',
  /** 422: a charge of the claim has no price yet. Give it one, or void it. */
  chargeUnpriced: 'charge-unpriced',
  /** 422: the claim would come to more than a claim can carry. */
  claimTooLarge: 'claim-too-large',
  /** 422: the patient has no primary policy on the day of the visit to send a new claim to. */
  noPrimaryPolicy: 'no-primary-policy',
} as const;

/** The most one service may cost: 10,000.00. */
export const MAX_UNIT_PRICE_CENTS = 1_000_000;
export const MAX_QUANTITY = 999;

export const chargeStatus = z.enum(['unpriced', 'billable', 'voided']);
export type ChargeStatus = z.infer<typeof chargeStatus>;

/**
 * One billable line of a visit. `unpriced` means that the visit named a code that is not on
 * the price list: it stands at nothing until billing gives it a price or voids it.
 */
export const charge = z.object({
  id,
  visitId: id,
  patientId: id,
  clinicId: id,
  /** As the visit named it. */
  code: z.string(),
  /** From the price list. `null` for a code that is not on it. */
  description: z.string().nullable(),
  quantity: z.number().int(),
  unitPriceCents: cents,
  /** Always quantity times unit price. */
  amountCents: cents,
  status: chargeStatus,
  /** Both are set exactly when the status is `voided`. */
  voidedReason: z.string().nullable(),
  voidedAt: instant.nullable(),
  /** Send it back with a change. An outdated one gets a 409 `outdated-version`. */
  version: z.number().int(),
});
export type Charge = z.infer<typeof charge>;

/**
 * PATCH /charges/:id. Changes the quantity, the unit price, or both. Possible until the
 * visit's claim is submitted: after that a 409 `claim-already-submitted`. A price makes an
 * unpriced charge billable. The draft claim of the visit follows the charge.
 */
export const updateCharge = z
  .object({
    version: z.number().int(),
    quantity: z.number().int().min(1).max(MAX_QUANTITY).optional(),
    unitPriceCents: cents.min(0).max(MAX_UNIT_PRICE_CENTS).optional(),
  })
  .refine(
    ({ quantity, unitPriceCents }) => quantity !== undefined || unitPriceCents !== undefined,
    {
      message: 'Send a quantity, a unit price, or both',
    },
  );
export type UpdateCharge = z.infer<typeof updateCharge>;

/**
 * POST /charges/:id/void. For a charge that should not be billed. The charge stays, with the
 * reason, and leaves the draft claim of the visit. Under the same rule as a change: not once
 * the claim is submitted. A repeat answers with the voided charge.
 */
export const voidCharge = z.object({ reason: z.string().trim().min(1).max(500) });
export type VoidCharge = z.infer<typeof voidCharge>;

export const claimStatus = z.enum(['draft', 'submitted', 'accepted', 'rejected', 'paid', 'denied']);
export type ClaimStatus = z.infer<typeof claimStatus>;

/** A claim as the worklist shows it. */
export const claimSummary = z.object({
  id,
  visitId: id,
  patientId: id,
  clinicId: id,
  /** The day of the visit on the clinic's calendar. */
  serviceDate: localDate,
  status: claimStatus,
  /** Whom the claim is sent to, as the policy named the payer when the claim was made. */
  payer: z.object({ code: z.string(), name: z.string() }),
  /** The sum of the lines. */
  billedCents: cents,
  /** Both come from the clearinghouse's answer, and are `null` until then. */
  paidCents: cents.nullable(),
  patientOwesCents: cents.nullable(),
  submittedAt: instant.nullable(),
  /** The rejected claim that this one corrects. */
  replacesClaimId: id.nullable(),
  /** Send it back when submitting. An outdated one gets a 409 `outdated-version`. */
  version: z.number().int(),
});
export type ClaimSummary = z.infer<typeof claimSummary>;

/** A charge as the claim carries it. While the claim is a draft, it follows the charge. */
export const claimLine = z.object({
  chargeId: id,
  code: z.string(),
  description: z.string().nullable(),
  quantity: z.number().int(),
  unitPriceCents: cents,
  amountCents: cents,
  /** Of the charge today. A claim with an `unpriced` line cannot be submitted. */
  chargeStatus,
});
export type ClaimLine = z.infer<typeof claimLine>;

/** GET /claims/:id. The claim with its lines and its history, oldest first. */
export const claim = claimSummary.extend({
  memberNumber: z.string(),
  groupNumber: z.string().nullable(),
  /** The claim that corrects this one, once there is one. */
  replacedByClaimId: id.nullable(),
  lines: z.array(claimLine),
  /** One entry for each status the claim reached. `byAccountId` is `null` for the system. */
  history: z.array(z.object({ status: claimStatus, at: instant, byAccountId: id.nullable() })),
});
export type Claim = z.infer<typeof claim>;

/**
 * GET /claims?clinicId=&status=&page=&pageSize=. The worklist of one clinic, newest first.
 * Pages are numbered from 1, and the answer says how many claims there are in all.
 */
export const claimsQuery = z.object({
  clinicId: id,
  status: claimStatus.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type ClaimsQuery = z.infer<typeof claimsQuery>;

export const claims = z.object({
  items: z.array(claimSummary),
  page: z.number().int(),
  pageSize: z.number().int(),
  /** Every claim that matches, on all pages. */
  total: z.number().int(),
});
export type Claims = z.infer<typeof claims>;

/**
 * POST /claims/:id/submit. Sends a draft on its way to the clearinghouse, which answers
 * later. Refused while a charge of the claim has no price, or when no line is left.
 */
export const submitClaim = z.object({ version: z.number().int() });
export type SubmitClaim = z.infer<typeof submitClaim>;

// POST /claims/:id/correct has no body. It answers 201 with a new draft that replaces a
// rejected claim: the visit's charges as they are now, to the patient's primary policy on the
// day of the visit as it is now. A repeat answers with the same draft.
