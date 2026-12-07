import { Injectable } from '@nestjs/common';
import type { BreakGlassGrant, OpenBreakGlassRequest } from '@wardline/contracts';
import type { Db } from '@wardline/db';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { Outbox } from '../../platform/events';
import { forbidden, ProblemError } from '../../platform/problem';
import { findOpenGrant, insertGrant, lockGrantsOf, type GrantRow } from './break-glass.sql';
import type { CheckedPatient } from './checked-patient';

/** How long a grant lasts (docs/permissions-matrix.md, break-glass, rule 2). */
export const BREAK_GLASS_MINUTES = 60;

function toGrant({ grantedAt, expiresAt, ...row }: GrantRow): BreakGlassGrant {
  return {
    ...row,
    reasonCode: row.reasonCode as BreakGlassGrant['reasonCode'],
    grantedAt: grantedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

/** Grants belong to one account. Patients, operators, keys and jobs have none. */
const clinicianOf = ({ actor }: TenantContext) => (actor.kind === 'staff' ? actor.accountId : null);

@Injectable()
export class BreakGlassService {
  constructor(
    private readonly audit: AuditService,
    private readonly outbox: Outbox,
  ) {}

  /**
   * The ID of the caller's open grant for this patient, if they have one. For
   * `PatientAccess`, which decides what the grant allows. It checks and records nothing.
   */
  async openGrantId(ctx: TenantContext, tx: Db, patientId: string): Promise<string | null> {
    const accountId = clinicianOf(ctx);
    if (!accountId) return null;
    const grant = await findOpenGrant(tx, ctx.clinicGroupId, accountId, patientId);
    return grant?.id ?? null;
  }

  /**
   * Opens a grant for the caller and this patient, and tells whoever listens for
   * `break-glass.opened`. Pass a transaction: the grant, its audit entry and the event are
   * written together. A second request while a grant is open is refused and names that grant,
   * so that one hour cannot be stretched without a new reason on record.
   *
   * `clinicIds` are the clinics where the patient is registered now. The grant keeps them,
   * because their admins are the ones who review it, also if the patient moves later.
   */
  async open(
    ctx: TenantContext,
    tx: Db,
    patient: CheckedPatient<'break-glass:open'> & { clinicIds: readonly string[] },
    request: Pick<OpenBreakGlassRequest, 'reasonCode' | 'reasonText'>,
  ): Promise<BreakGlassGrant> {
    const accountId = clinicianOf(ctx);
    if (!accountId) throw forbidden();
    const { clinicGroupId } = ctx;
    const { patientId } = patient;

    await lockGrantsOf(tx, clinicGroupId, accountId, patientId);
    const existing = await findOpenGrant(tx, clinicGroupId, accountId, patientId);
    if (existing) {
      throw new ProblemError(409, 'break-glass-already-open', undefined, undefined, {
        grantId: existing.id,
        expiresAt: existing.expiresAt.toISOString(),
      });
    }

    const grant = await insertGrant(tx, {
      clinicGroupId,
      accountId,
      patientId,
      reasonCode: request.reasonCode,
      reasonText: request.reasonText,
      minutes: BREAK_GLASS_MINUTES,
      reviewClinicIds: [...patient.clinicIds],
    });
    await this.audit.record(ctx, tx, {
      action: 'break-glass:open',
      resourceType: 'break-glass-grant',
      resourceId: grant.id,
      ...patient.audit,
      breakGlassGrantId: grant.id,
    });
    await this.outbox.publish(ctx, tx, 'break-glass.opened', {
      grantId: grant.id,
      patientId,
      accountId,
      clinicIds: [...patient.clinicIds],
    });
    return toGrant(grant);
  }
}
