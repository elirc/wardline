import { Injectable } from '@nestjs/common';
import type { PatientRestriction, SetPatientRestrictionRequest } from '@wardline/contracts';
import type { Db } from '@wardline/db';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { conflict, unprocessable } from '../../platform/problem';
import { PatientAccess } from './patient-access';

// What Prisma reports when a foreign key finds no row.
const NO_SUCH_ROW = 'P2003';

const accountOf = ({ actor }: TenantContext) => ('accountId' in actor ? actor.accountId : null);

/**
 * Restricting a record, and naming the care team that keeps access to its clinical parts
 * (docs/permissions-matrix.md, break-glass). `PatientAccess` applies the rule.
 */
@Injectable()
export class PatientRestrictionService {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly audit: AuditService,
  ) {}

  /** The flag and who is on the care team now. */
  async read(ctx: TenantContext, patientId: string): Promise<PatientRestriction> {
    const db = this.db.for(ctx);
    const grant = await this.access.require(ctx, db, patientId, 'patient:restrict');
    const state = await this.stateOf(ctx, db, patientId);
    await this.audit.recordAlways(ctx, db, {
      action: 'patient:restrict',
      resourceType: 'care-team',
      resourceIds: state.careTeam,
      ...grant.audit,
    });
    return state;
  }

  /** Restricts the record or lifts the restriction. The care team stays as it is. */
  setFlag(
    ctx: TenantContext,
    patientId: string,
    { version, restricted }: SetPatientRestrictionRequest,
  ): Promise<PatientRestriction> {
    return this.db.transaction(ctx, async (tx) => {
      const grant = await this.access.require(ctx, tx, patientId, 'patient:restrict');
      const patient = await tx.patient.findUniqueOrThrow({ where: { id: patientId } });
      if (patient.version !== version) throw conflict('outdated-version');
      if (patient.restricted === restricted) return this.stateOf(ctx, tx, patientId);

      const { count } = await tx.patient.updateMany({
        where: { id: patientId, version },
        data: { restricted, version: { increment: 1 } },
      });
      if (count === 0) throw conflict('outdated-version');
      await tx.patientRecordVersion.create({
        data: {
          clinicGroupId: ctx.clinicGroupId,
          patientId,
          entityType: 'patient',
          entityId: patientId,
          // Kept with the status, which is where the record shows the flag.
          fieldGroup: 'identity',
          before: { restricted: patient.restricted },
          after: { restricted },
          changedBy: accountOf(ctx),
        },
      });
      await this.audit.record(ctx, tx, {
        action: 'patient:restrict',
        resourceType: 'patient',
        resourceId: patientId,
        ...grant.audit,
      });
      return this.stateOf(ctx, tx, patientId);
    });
  }

  /** Puts one staff member on the care team. Somebody who is on it already stays on it. */
  addMember(
    ctx: TenantContext,
    patientId: string,
    staffMemberId: string,
  ): Promise<PatientRestriction> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const grant = await this.access.require(ctx, tx, patientId, 'patient:restrict');
      const added = await tx.careTeamMember
        .createMany({
          data: [{ clinicGroupId, patientId, staffMemberId, addedBy: accountOf(ctx) }],
          // The table allows one open row for each person and patient.
          skipDuplicates: true,
        })
        .catch((error: unknown) => {
          // Not a staff member of this clinic group. The foreign key is the check, so that
          // this module does not query the staff tables.
          if ((error as { code?: unknown }).code === NO_SUCH_ROW) {
            throw unprocessable('unknown-staff-member');
          }
          throw error;
        });
      if (added.count > 0) await this.recordMember(ctx, tx, staffMemberId, grant.audit);
      return this.stateOf(ctx, tx, patientId);
    });
  }

  /** Takes one staff member off the care team. Their row stays, with an end. */
  removeMember(
    ctx: TenantContext,
    patientId: string,
    staffMemberId: string,
  ): Promise<PatientRestriction> {
    return this.db.transaction(ctx, async (tx) => {
      const grant = await this.access.require(ctx, tx, patientId, 'patient:restrict');
      const removed = await tx.careTeamMember.updateMany({
        where: { patientId, staffMemberId, removedAt: null },
        data: { removedAt: new Date(), removedBy: accountOf(ctx) },
      });
      if (removed.count > 0) await this.recordMember(ctx, tx, staffMemberId, grant.audit);
      return this.stateOf(ctx, tx, patientId);
    });
  }

  // Whether the person joined or left is in their row, with who did it and when.
  private recordMember(
    ctx: TenantContext,
    tx: Db,
    staffMemberId: string,
    audit: { patientId?: string; clinicId?: string },
  ) {
    return this.audit.record(ctx, tx, {
      action: 'patient:restrict',
      resourceType: 'care-team-member',
      resourceId: staffMemberId,
      ...audit,
    });
  }

  private async stateOf(ctx: TenantContext, db: Db, patientId: string) {
    const { clinicGroupId } = ctx;
    const patient = await db.patient.findFirstOrThrow({
      where: { id: patientId, clinicGroupId },
      select: { restricted: true, version: true },
    });
    const team = await db.careTeamMember.findMany({
      where: { clinicGroupId, patientId, removedAt: null },
      orderBy: { id: 'asc' },
      select: { staffMemberId: true },
    });
    return { ...patient, careTeam: team.map((member) => member.staffMemberId) };
  }
}
