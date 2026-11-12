import { Injectable } from '@nestjs/common';
import {
  billingProblem,
  type Claim,
  type Claims,
  type ClaimsQuery,
  type SubmitClaim,
} from '@wardline/contracts';
import type { Db } from '@wardline/db';
import type { Permission } from '@wardline/permissions';
import type { PatientGrant } from '../patients';
import { AuditService, type AuditAction } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { conflict, forbidden, notFound, unprocessable } from '../../platform/problem';
import { BillingAccess, reachesClinic } from './billing-access';
import { CLAIM_PARTS, toClaim, toClaimSummary, type ClaimRow } from './billing-views';
import { lockVisitBilling } from './billing.sql';
import { openDraft } from './claim-drafts';
import { primaryCoverOn } from './directory';

const accountOf = ({ actor }: TenantContext) => ('accountId' in actor ? actor.accountId : null);

/** Shows claims, submits drafts, and replaces rejected claims with corrected ones. */
@Injectable()
export class ClaimsService {
  constructor(
    private readonly db: Database,
    private readonly access: BillingAccess,
    private readonly audit: AuditService,
    private readonly outbox: Outbox,
  ) {}

  /** The worklist of one clinic, newest first, a page at a time. */
  async list(ctx: TenantContext, query: ClaimsQuery): Promise<Claims> {
    const { clinicId, status, page, pageSize } = query;
    const db = this.db.for(ctx);
    if (!reachesClinic(ctx, 'claim:read', clinicId)) {
      await this.audit.recordAlways(ctx, db, {
        action: 'claim:read',
        resourceType: 'claim',
        clinicId,
        outcome: 'denied',
      });
      throw forbidden();
    }
    const where = { clinicGroupId: ctx.clinicGroupId, clinicId, status };
    const [total, rows] = await Promise.all([
      db.claim.count({ where }),
      db.claim.findMany({
        where,
        // IDs are uuidv7, so this is the order in which the claims were made.
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    // One entry for the list, with the claims it showed (ADR 4).
    await this.audit.recordAlways(ctx, db, {
      action: 'claim:read',
      resourceType: 'claim',
      resourceIds: rows.map((row) => row.id),
      clinicId,
    });
    return { items: rows.map(toClaimSummary), page, pageSize, total };
  }

  /** One claim with its lines and its history. */
  async read(ctx: TenantContext, claimId: string): Promise<Claim> {
    const db = this.db.for(ctx);
    const { row, grant } = await this.find(ctx, db, claimId, 'claim:read');
    await this.record(ctx, db, 'claim:read', row, grant, true);
    return toClaim(row);
  }

  /**
   * Submits a draft. The status, the history, the audit entry and `claim.ready` are written in
   * one transaction. Sending the claim to the clearinghouse is the work of whoever handles
   * that event, so the caller does not wait for a partner.
   */
  submit(
    ctx: TenantContext,
    claimId: string,
    { version }: SubmitClaim,
    now = new Date(),
  ): Promise<Claim> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const { row: claim, grant } = await this.open(ctx, tx, claimId);
      if (claim.version !== version) throw conflict(billingProblem.outdatedVersion);
      if (claim.status !== 'draft') throw conflict(billingProblem.claimNotDraft);
      if (claim.lines.length === 0) throw unprocessable(billingProblem.claimEmpty);
      if (claim.lines.some((line) => line.charge.status === 'unpriced')) {
        throw unprocessable(billingProblem.chargeUnpriced);
      }

      await tx.claim.update({
        where: { id: claimId, clinicGroupId },
        data: { status: 'submitted', submittedAt: now, version: { increment: 1 } },
      });
      await tx.claimEvent.create({
        data: { clinicGroupId, claimId, status: 'submitted', byAccountId: accountOf(ctx) },
      });
      const submitted = await this.load(ctx, tx, claimId);
      await this.record(ctx, tx, 'claim:submit', submitted, grant);
      await this.outbox.publish(ctx, tx, 'claim.ready', {
        claimId,
        visitId: claim.visitId,
        clinicId: claim.clinicId,
        patientId: claim.patientId,
      });
      return toClaim(submitted);
    });
  }

  /**
   * Makes the draft that replaces a rejected claim: the visit's charges as they are now, to
   * the patient's primary policy on the day of the visit as it is now. The rejected claim
   * stays as it was sent. A repeat answers with the draft that exists.
   */
  correct(ctx: TenantContext, claimId: string): Promise<Claim> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const { row: rejected, grant } = await this.open(ctx, tx, claimId);
      if (rejected.replacedBy) {
        const existing = await this.load(ctx, tx, rejected.replacedBy.id);
        await this.record(ctx, tx, 'claim:read', existing, grant, true);
        return toClaim(existing);
      }
      if (rejected.status !== 'rejected') throw conflict(billingProblem.claimNotRejected);

      const { visitId, patientId, clinicId } = rejected;
      const serviceDate = rejected.serviceDate.toISOString().slice(0, 10);
      const cover = await primaryCoverOn(tx, patientId, serviceDate);
      if (!cover) throw unprocessable(billingProblem.noPrimaryPolicy);
      const charges = await tx.charge.findMany({
        where: { clinicGroupId, visitId, status: { not: 'voided' } },
        orderBy: { id: 'asc' },
      });
      if (charges.length === 0) throw unprocessable(billingProblem.claimEmpty);

      const draft = await openDraft(tx, clinicGroupId, {
        visitId,
        patientId,
        clinicId,
        serviceDate,
        cover,
        charges,
        replacesClaimId: claimId,
        byAccountId: accountOf(ctx),
      });
      const corrected = await this.load(ctx, tx, draft.id);
      await this.record(ctx, tx, 'claim:correct', corrected, grant);
      return toClaim(corrected);
    });
  }

  /** Loads a claim and checks that the caller may use `permission` on it. */
  private async find(ctx: TenantContext, db: Db, claimId: string, permission: Permission) {
    const row = await this.load(ctx, db, claimId);
    const grant = await this.access.require(ctx, db, { type: 'claim', ...row }, permission);
    return { row, grant };
  }

  /**
   * For a change: checks access, then reads the claim again under the lock of its visit,
   * where changes to its charges wait too.
   */
  private async open(ctx: TenantContext, tx: Db, claimId: string) {
    const { row: seen, grant } = await this.find(ctx, tx, claimId, 'claim:submit');
    await lockVisitBilling(tx, ctx.clinicGroupId, seen.visitId);
    return { row: await this.load(ctx, tx, claimId), grant };
  }

  /** A claim in another clinic group is the same 404 as none at all. */
  private async load(ctx: TenantContext, db: Db, claimId: string): Promise<ClaimRow> {
    const row = await db.claim.findFirst({
      where: { id: claimId, clinicGroupId: ctx.clinicGroupId },
      include: CLAIM_PARTS,
    });
    if (!row) throw notFound('claim');
    return row;
  }

  /** The audit entry for one claim. A read is kept whatever becomes of the transaction. */
  private record(
    ctx: TenantContext,
    db: Db,
    action: AuditAction,
    row: ClaimRow,
    grant: PatientGrant,
    read = false,
  ) {
    const entry = {
      action,
      resourceType: 'claim',
      resourceId: row.id,
      ...grant.audit,
      clinicId: row.clinicId,
      // A claim shows the member's numbers.
      fieldGroups: ['insurance'],
    };
    return read ? this.audit.recordAlways(ctx, db, entry) : this.audit.record(ctx, db, entry);
  }
}
