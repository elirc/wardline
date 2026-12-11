import { z } from 'zod';
import { cents, id, instant } from './common';

/**
 * GET /reports/claims-ageing: what insurers have not answered for yet, by clinic and payer and
 * by the age of the claim. Totals only: no claim, no visit and no patient is named.
 *
 * A claim is open while it is `submitted` or `accepted`, and while it is `rejected` and no
 * correction of it has been sent. Drafts, paid and denied claims are not here. Its age is the
 * number of days since it was submitted, on the calendar of its clinic, and its amount is
 * what was billed.
 */
export const claimsAgeingQuery = z.object({
  /** One clinic. Without it, every clinic where the caller may read the report. */
  clinicId: id.optional(),
});
export type ClaimsAgeingQuery = z.infer<typeof claimsAgeingQuery>;

/** Whole cents in the clinic group's currency. The four buckets add up to the total. */
export const claimsAgeingAmounts = z.object({
  days0to30Cents: cents,
  days31to60Cents: cents,
  days61to90Cents: cents,
  over90DaysCents: cents,
  totalCents: cents,
  /** How many open claims the amounts come from. */
  claims: z.number().int().min(0),
});
export type ClaimsAgeingAmounts = z.infer<typeof claimsAgeingAmounts>;

export const claimsAgeingRow = claimsAgeingAmounts.extend({
  clinicId: id,
  /** As the claims carry them. The name is the one on the claim that was submitted last. */
  payerCode: z.string(),
  payerName: z.string(),
});
export type ClaimsAgeingRow = z.infer<typeof claimsAgeingRow>;

export const claimsAgeing = z.object({
  /** The moment the ages were counted at. The report is worked out when it is asked for. */
  asOf: instant,
  /** By clinic and then by payer code. A clinic or a payer without open claims has no row. */
  items: z.array(claimsAgeingRow),
  totals: claimsAgeingAmounts,
});
export type ClaimsAgeing = z.infer<typeof claimsAgeing>;
