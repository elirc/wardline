import { Injectable } from '@nestjs/common';
import type { Db } from '@wardline/db';
import { canAtClinic, type Permission } from '@wardline/permissions';
import { PatientAccess, type PatientGrant } from '../patients';
import { AuditService } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import { forbidden } from '../../platform/problem';

/** The charge or the claim somebody asks for, as far as access is concerned. */
export interface BillingRow {
  type: 'charge' | 'claim';
  id: string;
  patientId: string;
  clinicId: string;
}

/** Whether the caller holds the permission at this clinic. Jobs act for the whole group. */
export function reachesClinic(ctx: TenantContext, permission: Permission, clinicId: string) {
  const subject = subjectOf(ctx.actor);
  return ctx.actor.kind === 'system' || (!!subject && canAtClinic(subject, permission, clinicId));
}

/** The row check of ADR 3 for charges and claims. */
@Injectable()
export class BillingAccess {
  constructor(
    private readonly access: PatientAccess,
    private readonly audit: AuditService,
  ) {}

  /**
   * Billing staff work with the charges and claims of the clinics where they hold the role:
   * the patient has to be within their reach, and the visit has to have been at such a
   * clinic. Reaching the patient through another clinic is not enough. A refusal is recorded
   * with the patient, and stays recorded when the caller's transaction rolls back.
   */
  async require(
    ctx: TenantContext,
    db: Db,
    row: BillingRow,
    permission: Permission,
  ): Promise<PatientGrant> {
    const grant = await this.access.require(ctx, db, row.patientId, permission);
    if (!reachesClinic(ctx, permission, row.clinicId)) {
      await this.audit.recordAlways(ctx, db, {
        action: permission,
        resourceType: row.type,
        resourceId: row.id,
        ...grant.audit,
        clinicId: row.clinicId,
        outcome: 'denied',
      });
      throw forbidden();
    }
    return grant;
  }
}
