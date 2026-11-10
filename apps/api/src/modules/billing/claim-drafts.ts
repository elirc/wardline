import type { Charge, Claim, Db } from '@wardline/db';
import { sumCents } from '@wardline/money';
import type { LocalDate } from '@wardline/time';
import type { Cover } from './directory';

/** What a claim line copies from its charge. */
export type BilledCharge = Pick<
  Charge,
  'id' | 'code' | 'quantity' | 'unitPriceCents' | 'amountCents'
>;

export interface NewDraft {
  visitId: string;
  patientId: string;
  clinicId: string;
  /** The day of the visit on the clinic's calendar. */
  serviceDate: LocalDate;
  cover: Cover;
  /** The charges to bill. Voided ones are not among them. */
  charges: readonly BilledCharge[];
  /** The rejected claim that this one corrects. */
  replacesClaimId?: string;
  /** Who asked for it. Nobody did when the visit's event made it. */
  byAccountId?: string | null;
}

/**
 * Writes a draft claim with one line for each charge, and the first row of its history. Call
 * it in the transaction of whatever leads to the claim.
 */
export async function openDraft(tx: Db, clinicGroupId: string, draft: NewDraft): Promise<Claim> {
  const { serviceDate, cover, charges, replacesClaimId, byAccountId = null, ...visit } = draft;
  const claim = await tx.claim.create({
    data: {
      clinicGroupId,
      ...visit,
      ...cover,
      // Prisma carries a `date` as midnight UTC.
      serviceDate: new Date(`${serviceDate}T00:00:00Z`),
      billedCents: sumCents(charges.map((charge) => charge.amountCents)),
      replacesClaimId,
    },
  });
  await tx.claimLine.createMany({
    data: charges.map(({ id, code, quantity, unitPriceCents, amountCents }) => ({
      clinicGroupId,
      claimId: claim.id,
      chargeId: id,
      code,
      quantity,
      unitPriceCents,
      amountCents,
    })),
  });
  await tx.claimEvent.create({
    data: { clinicGroupId, claimId: claim.id, status: 'draft', byAccountId },
  });
  return claim;
}
