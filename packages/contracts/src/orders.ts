import { z } from 'zod';
import { id, instant, page, pageQuery } from './common';

/**
 * Orders: a prescription or a lab request that a clinician writes during a visit. Wardline keeps
 * every line as it was typed. It does not look a medication or a test up, and it never checks,
 * completes or suggests anything.
 */

/** Codes that screens act on. The status is in the name of each group. */
export const orderProblem = {
  /** 409: the order changed since it was read. Read it again. */
  outdatedVersion: 'outdated-version',
  /** 409: the order is not in a state that allows this change. Only a draft is rewritten, signed or cancelled. */
  invalidTransition: 'invalid-transition',
  /** 422: the visit is completed, so no new order can be written for it. */
  visitNotOpen: 'visit-not-open',
} as const;

export const orderKind = z.enum(['prescription', 'lab']);
export type OrderKind = z.infer<typeof orderKind>;

export const orderStatus = z.enum([
  'draft',
  'signed',
  'sent',
  'acknowledged',
  'rejected',
  'completed',
  'cancelled',
]);
export type OrderStatus = z.infer<typeof orderStatus>;

export const MAX_ORDER_ITEMS = 20;

const typed = (max: number) => z.string().trim().min(1).max(max);

/** One line of a prescription. All four are free text, such as "30 tablets" or "none". */
export const prescriptionItem = z.object({
  medication: typed(200),
  directions: typed(1000),
  quantity: typed(100),
  refills: typed(100),
});
export type PrescriptionItem = z.infer<typeof prescriptionItem>;

/** One test of a lab request, in the clinician's words. */
export const labOrderItem = z.object({
  test: typed(200),
  note: typed(1000).nullable().default(null),
});
export type LabOrderItem = z.infer<typeof labOrderItem>;

const lines = <T extends z.ZodType>(item: T) => z.array(item).min(1).max(MAX_ORDER_ITEMS);
const prescriptionLines = { kind: z.literal('prescription'), items: lines(prescriptionItem) };
const labLines = { kind: z.literal('lab'), items: lines(labOrderItem) };

/** POST /visits/:id/orders. Answers 201 with a draft. The visit has to be open. */
export const draftOrder = z.discriminatedUnion('kind', [
  z.object(prescriptionLines),
  z.object(labLines),
]);
export type DraftOrder = z.infer<typeof draftOrder>;

/**
 * PATCH /orders/:id. Replaces what a draft says, the kind included: until somebody signs it, a
 * draft is nothing yet.
 */
export const rewriteOrder = z.discriminatedUnion('kind', [
  z.object({ version: z.number().int(), ...prescriptionLines }),
  z.object({ version: z.number().int(), ...labLines }),
]);
export type RewriteOrder = z.infer<typeof rewriteOrder>;

/**
 * POST /orders/:id/sign. The version says which text the physician read, so a draft that was
 * rewritten meanwhile is not signed unseen. A repeat gets the same 409 `outdated-version`.
 */
export const signOrder = z.object({ version: z.number().int() });
export type SignOrder = z.infer<typeof signOrder>;

/** POST /orders/:id/cancel. The order stays on record, with who cancelled it and why. */
export const cancelOrder = z.object({
  version: z.number().int(),
  reason: z.string().trim().min(1).max(200),
});
export type CancelOrder = z.infer<typeof cancelOrder>;

const orderFacts = {
  id,
  visitId: id,
  patientId: id,
  clinicId: id,
  status: orderStatus,
  /** Accounts. The staff list has their names. */
  orderedBy: id,
  signedBy: id.nullable(),
  signedAt: instant.nullable(),
  cancelledBy: id.nullable(),
  cancelledAt: instant.nullable(),
  cancelledReason: z.string().nullable(),
  /** What the pharmacy or the lab calls the order, once it has answered. */
  partnerRef: z.string().nullable(),
  createdAt: instant,
  /** Send it back with every change. An outdated one gets a 409 `outdated-version`. */
  version: z.number().int(),
};

/** What `order:read` covers: the order, its lines in the order they were typed, and who did what. */
export const order = z.discriminatedUnion('kind', [
  z.object({ ...orderFacts, ...prescriptionLines }),
  z.object({ ...orderFacts, ...labLines }),
]);
export type Order = z.infer<typeof order>;

/** GET /patients/:id/orders, newest first, in every status. */
export const patientOrdersQuery = pageQuery;
export const patientOrders = page(order);
export type PatientOrders = z.infer<typeof patientOrders>;
