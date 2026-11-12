import { Injectable } from '@nestjs/common';
import {
  billingProblem,
  type Charge,
  type UpdateCharge,
  type VoidCharge,
} from '@wardline/contracts';
import type { Db } from '@wardline/db';
import { multiplyCents } from '@wardline/money';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { conflict, notFound, unprocessable } from '../../platform/problem';
import { BillingAccess } from './billing-access';
import { CHARGE_PARTS, currentClaimOf, toCharge, type ChargeRow } from './billing-views';
import { lockVisitBilling } from './billing.sql';

/** What an `integer` column holds, which is what a claim's total is kept in. */
const MAX_CLAIM_CENTS = 2_147_483_647;

const accountOf = ({ actor }: TenantContext) => ('accountId' in actor ? actor.accountId : null);

/** Changes and voids charges, and keeps the draft claim of the visit in step with them. */
@Injectable()
export class ChargesService {
  constructor(
    private readonly db: Database,
    private readonly access: BillingAccess,
    private readonly audit: AuditService,
  ) {}

  /**
   * Changes the quantity or the unit price of a charge. A price makes an unpriced charge
   * billable. The charge, the line and the total of the draft claim, and the audit entry are
   * written in one transaction.
   */
  update(
    ctx: TenantContext,
    chargeId: string,
    { version, ...wanted }: UpdateCharge,
  ): Promise<Charge> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const { charge, claimId, grant } = await this.open(ctx, tx, chargeId);
      if (charge.version !== version) throw conflict(billingProblem.outdatedVersion);
      if (charge.status === 'voided') throw conflict(billingProblem.chargeVoided);

      const quantity = wanted.quantity ?? charge.quantity;
      const unitPriceCents = wanted.unitPriceCents ?? charge.unitPriceCents;
      const amounts = {
        quantity,
        unitPriceCents,
        amountCents: multiplyCents(unitPriceCents, quantity),
      };
      const changed = await tx.charge.update({
        where: { id: chargeId, clinicGroupId },
        data: {
          ...amounts,
          // Somebody has now said what it costs, even if that is nothing.
          ...(wanted.unitPriceCents !== undefined && { status: 'billable' as const }),
          version: { increment: 1 },
        },
        include: CHARGE_PARTS,
      });
      if (claimId) {
        await tx.claimLine.updateMany({
          where: { clinicGroupId, claimId, chargeId },
          data: amounts,
        });
        await this.total(tx, clinicGroupId, claimId);
      }
      await this.audit.record(ctx, tx, {
        action: 'charge:update',
        resourceType: 'charge',
        resourceId: chargeId,
        ...grant.audit,
        clinicId: charge.clinicId,
      });
      return toCharge(changed);
    });
  }

  /**
   * Voids a charge that should not be billed. The row stays, with who, when and why, and its
   * line leaves the draft claim. A repeat answers with the voided charge and changes nothing.
   */
  voidCharge(
    ctx: TenantContext,
    chargeId: string,
    { reason }: VoidCharge,
    now = new Date(),
  ): Promise<Charge> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const { charge, claimId, grant } = await this.open(ctx, tx, chargeId, 'voided');
      const about = {
        resourceType: 'charge',
        resourceId: chargeId,
        ...grant.audit,
        clinicId: charge.clinicId,
      };
      if (charge.status === 'voided') {
        await this.audit.recordAlways(ctx, tx, { action: 'charge:read', ...about });
        return toCharge(charge);
      }

      const voided = await tx.charge.update({
        where: { id: chargeId, clinicGroupId },
        data: {
          status: 'voided',
          voidedReason: reason,
          voidedAt: now,
          voidedByAccountId: accountOf(ctx),
          version: { increment: 1 },
        },
        include: CHARGE_PARTS,
      });
      if (claimId) {
        await tx.claimLine.deleteMany({ where: { clinicGroupId, claimId, chargeId } });
        await this.total(tx, clinicGroupId, claimId);
      }
      await this.audit.record(ctx, tx, { action: 'charge:void', ...about });
      return toCharge(voided);
    });
  }

  /**
   * Checks access, then reads the charge under the lock of its visit, where a submission of
   * the claim waits too. Answers with the draft claim to keep in step, if the visit has one.
   * A charge whose claim has gone out is refused, unless it is already in the state `settled`:
   * that is a repeat, and gets its answer.
   */
  private async open(ctx: TenantContext, tx: Db, chargeId: string, settled?: ChargeRow['status']) {
    const { clinicGroupId } = ctx;
    // A charge in another clinic group is the same 404 as none at all.
    const found = await tx.charge.findFirst({
      where: { id: chargeId, clinicGroupId },
      select: { id: true, patientId: true, clinicId: true, visitId: true },
    });
    if (!found) throw notFound('charge');
    const grant = await this.access.require(ctx, tx, { type: 'charge', ...found }, 'charge:update');

    await lockVisitBilling(tx, clinicGroupId, found.visitId);
    const charge = await tx.charge.findFirstOrThrow({
      where: { id: chargeId, clinicGroupId },
      include: CHARGE_PARTS,
    });
    const claim = await currentClaimOf(tx, clinicGroupId, charge.visitId);
    if (claim && claim.status !== 'draft' && charge.status !== settled) {
      throw conflict(billingProblem.claimSubmitted);
    }
    return { charge, claimId: claim?.status === 'draft' ? claim.id : null, grant };
  }

  /** Sets the draft's total to the sum of its lines, and tells whoever holds an older version. */
  private async total(tx: Db, clinicGroupId: string, claimId: string) {
    const { _sum } = await tx.claimLine.aggregate({
      where: { clinicGroupId, claimId },
      _sum: { amountCents: true },
    });
    const billedCents = _sum.amountCents ?? 0;
    if (billedCents > MAX_CLAIM_CENTS) throw unprocessable(billingProblem.claimTooLarge);
    await tx.claim.update({
      where: { id: claimId, clinicGroupId },
      data: { billedCents, version: { increment: 1 } },
    });
  }
}
