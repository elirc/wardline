import { Injectable } from '@nestjs/common';
import type {
  BreakGlassGrantForReview,
  BreakGlassListQuery,
  Page,
  ReviewBreakGlassRequest,
} from '@wardline/contracts';
import type { BreakGlassGrant as GrantRow, Prisma } from '@wardline/db';
import { grantFor } from '@wardline/permissions';
import { z } from 'zod';
import { AuditService } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { conflict, forbidden, notFound, ProblemError } from '../../platform/problem';

const uuid = z.uuid();

function toReview(row: GrantRow): BreakGlassGrantForReview {
  return {
    id: row.id,
    patientId: row.patientId,
    accountId: row.accountId,
    reasonCode: row.reasonCode as BreakGlassGrantForReview['reasonCode'],
    reasonText: row.reasonText,
    grantedAt: row.grantedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    reviewOutcome: row.reviewOutcome as BreakGlassGrantForReview['reviewOutcome'],
    reviewNote: row.reviewNote,
  };
}

/**
 * The review of break-glass grants by the admins of the patient's clinics
 * (docs/permissions-matrix.md, break-glass, rule 5). A grant keeps the patient's clinics from
 * the moment it was opened, so nothing here asks about the patient.
 */
@Injectable()
export class BreakGlassReviewService {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /** The grants the caller may review, newest first, with the reason the clinician gave. */
  async list(
    ctx: TenantContext,
    { status, cursor, limit }: BreakGlassListQuery,
  ): Promise<Page<BreakGlassGrantForReview>> {
    const db = this.db.for(ctx);
    const [before] = cursor ? decodeCursor(cursor, 1) : [];
    if (before !== undefined && !uuid.safeParse(before).success) {
      throw new ProblemError(400, 'invalid-cursor');
    }
    const where: Prisma.BreakGlassGrantWhereInput = {
      clinicGroupId: ctx.clinicGroupId,
      ...this.withinReachOf(ctx),
      ...(status === 'pending' && { reviewedBy: null }),
      ...(status === 'reviewed' && { reviewedBy: { not: null } }),
      ...(before && { id: { lt: before } }),
    };
    const rows = await db.breakGlassGrant.findMany({
      where,
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const { items, nextCursor } = toPage(rows, limit, (row) => [row.id]);
    // The list shows why each clinician asked, so reading it is recorded like any other read.
    await this.audit.recordAlways(ctx, db, {
      action: 'break-glass:review',
      resourceType: 'break-glass-grant',
      resourceIds: items.map((row) => row.id),
    });
    return { items: items.map(toReview), nextCursor };
  }

  /**
   * Records what an admin found. A grant is reviewed once, and never by the clinician who
   * opened it, whatever roles they hold. The finding and its audit entry are written together.
   */
  review(
    ctx: TenantContext,
    grantId: string,
    { outcome, note }: ReviewBreakGlassRequest,
  ): Promise<BreakGlassGrantForReview> {
    return this.db.transaction(ctx, async (tx) => {
      const { clinicGroupId, actor } = ctx;
      const reviewer = actor.kind === 'staff' ? actor.accountId : null;
      const grant = await tx.breakGlassGrant.findFirst({ where: { id: grantId, clinicGroupId } });
      const mine = await tx.breakGlassGrant.count({
        where: { id: grantId, clinicGroupId, ...this.withinReachOf(ctx) },
      });
      const entry = {
        action: 'break-glass:review',
        resourceType: 'break-glass-grant',
        resourceId: grantId,
      } as const;
      if (!grant || !reviewer || mine === 0 || grant.accountId === reviewer) {
        await this.audit.recordAlways(ctx, tx, {
          ...entry,
          // As in `PatientAccess`: an ID that found nothing is not recorded as a grant.
          ...(grant && { patientId: grant.patientId, breakGlassGrantId: grant.id }),
          outcome: 'denied',
        });
        if (!grant) throw notFound('break-glass-grant');
        throw forbidden(
          grant.accountId === reviewer ? 'Nobody reviews their own grant.' : undefined,
        );
      }

      // The filter is what decides between two admins at once: the second finds no row.
      const { count } = await tx.breakGlassGrant.updateMany({
        where: { id: grantId, clinicGroupId, reviewedBy: null },
        data: {
          reviewedBy: reviewer,
          reviewedAt: new Date(),
          reviewOutcome: outcome,
          reviewNote: note ?? null,
        },
      });
      if (count === 0) throw conflict('break-glass-already-reviewed');
      await this.audit.record(ctx, tx, {
        ...entry,
        patientId: grant.patientId,
        breakGlassGrantId: grant.id,
      });
      const reviewed = await tx.breakGlassGrant.findFirstOrThrow({
        where: { id: grantId, clinicGroupId },
      });
      return toReview(reviewed);
    });
  }

  /** Grants of patients at a clinic where the caller is an admin. */
  private withinReachOf({ actor }: TenantContext): Prisma.BreakGlassGrantWhereInput {
    const subject = subjectOf(actor);
    const reach = subject && grantFor(subject, 'break-glass:review');
    if (reach?.group) return {};
    return { reviewClinicIds: { hasSome: [...(reach?.clinicIds ?? [])] } };
  }
}
