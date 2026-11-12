import type { Charge, Claim, ClaimLine, ClaimSummary } from '@wardline/contracts';
import type { Claim as ClaimColumns, Db, Prisma } from '@wardline/db';

/** What a charge shows beside its own columns: the description from the price list. */
export const CHARGE_PARTS = {
  serviceCode: { select: { description: true } },
} satisfies Prisma.ChargeInclude;
export type ChargeRow = Prisma.ChargeGetPayload<{ include: typeof CHARGE_PARTS }>;

/** A claim with its lines in the order of their charges, its history, and its correction. */
export const CLAIM_PARTS = {
  lines: {
    orderBy: { chargeId: 'asc' },
    include: { charge: { select: { status: true, ...CHARGE_PARTS } } },
  },
  events: { orderBy: { id: 'asc' } },
  replacedBy: { select: { id: true } },
} satisfies Prisma.ClaimInclude;
export type ClaimRow = Prisma.ClaimGetPayload<{ include: typeof CLAIM_PARTS }>;

/** Fields are named one by one, so a new column is not shown by accident. */
export const toCharge = (row: ChargeRow): Charge => ({
  id: row.id,
  visitId: row.visitId,
  patientId: row.patientId,
  clinicId: row.clinicId,
  code: row.code,
  description: row.serviceCode?.description ?? null,
  quantity: row.quantity,
  unitPriceCents: row.unitPriceCents,
  amountCents: row.amountCents,
  status: row.status,
  voidedReason: row.voidedReason,
  voidedAt: row.voidedAt?.toISOString() ?? null,
  version: row.version,
});

export const toClaimSummary = (row: ClaimColumns): ClaimSummary => ({
  id: row.id,
  visitId: row.visitId,
  patientId: row.patientId,
  clinicId: row.clinicId,
  // A `date` column travels as midnight UTC.
  serviceDate: row.serviceDate.toISOString().slice(0, 10),
  status: row.status,
  payer: { code: row.payerCode, name: row.payerName },
  billedCents: row.billedCents,
  paidCents: row.paidCents,
  patientOwesCents: row.patientOwesCents,
  submittedAt: row.submittedAt?.toISOString() ?? null,
  replacesClaimId: row.replacesClaimId,
  version: row.version,
});

const toLine = (line: ClaimRow['lines'][number]): ClaimLine => ({
  chargeId: line.chargeId,
  code: line.code,
  description: line.charge.serviceCode?.description ?? null,
  quantity: line.quantity,
  unitPriceCents: line.unitPriceCents,
  amountCents: line.amountCents,
  chargeStatus: line.charge.status,
});

export const toClaim = (row: ClaimRow): Claim => ({
  ...toClaimSummary(row),
  memberNumber: row.memberNumber,
  groupNumber: row.groupNumber,
  replacedByClaimId: row.replacedBy?.id ?? null,
  lines: row.lines.map(toLine),
  history: row.events.map(({ status, createdAt, byAccountId }) => ({
    status,
    at: createdAt.toISOString(),
    byAccountId,
  })),
});

/**
 * The claim that speaks for a visit now: the one that no other claim corrects. Nothing for a
 * visit that was billed without insurance.
 */
export function currentClaimOf(db: Db, clinicGroupId: string, visitId: string) {
  return db.claim.findFirst({
    where: { clinicGroupId, visitId, replacedBy: { is: null } },
    select: { id: true, status: true },
  });
}
