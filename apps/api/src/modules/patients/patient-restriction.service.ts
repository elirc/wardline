import { Injectable } from '@nestjs/common';
import type { PatientRestriction, SetPatientRestrictionRequest } from '@wardline/contracts';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { conflict, unprocessable } from '../../platform/problem';
import { PatientAccess } from './patient-access';

// What Prisma reports when a foreign key finds no row.
const NO_SUCH_ROW = 'P2003';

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

  /**
   * Sets whether the record is restricted and replaces the care team, in one transaction with
   * the history and the audit entry. People who leave the team keep their row, with an end.
   */
  set(
    ctx: TenantContext,
    patientId: string,
    { version, restricted, careTeam }: SetPatientRestrictionRequest,
  ): Promise<PatientRestriction> {
    const { clinicGroupId, actor } = ctx;
    const wanted = [...new Set(careTeam)];
    return this.db.transaction(ctx, async (tx) => {
      const grant = await this.access.require(ctx, tx, patientId, 'patient:restrict');
      const patient = await tx.patient.findUniqueOrThrow({ where: { id: patientId } });
      if (patient.version !== version) throw conflict('outdated-version');

      const team = await tx.careTeamMember.findMany({ where: { patientId, removedAt: null } });
      const current = new Set(team.map((member) => member.staffMemberId));
      const joining = wanted.filter((id) => !current.has(id));
      const leaving = team.filter((member) => !wanted.includes(member.staffMemberId));
      const flagChanges = patient.restricted !== restricted;
      if (!flagChanges && joining.length === 0 && leaving.length === 0) {
        return { restricted, careTeam: wanted, version };
      }

      // The version guards the team as well as the flag, so two admins cannot both replace it.
      const { count } = await tx.patient.updateMany({
        where: { id: patientId, version },
        data: { restricted, version: { increment: 1 } },
      });
      if (count === 0) throw conflict('outdated-version');
      await tx.careTeamMember.updateMany({
        where: { id: { in: leaving.map((member) => member.id) } },
        data: { removedAt: new Date() },
      });
      const changedBy = 'accountId' in actor ? actor.accountId : null;
      try {
        await tx.careTeamMember.createMany({
          data: joining.map((staffMemberId) => ({
            clinicGroupId,
            patientId,
            staffMemberId,
            addedBy: changedBy,
          })),
        });
      } catch (error) {
        // Not a staff member of this clinic group. The foreign key is the check, so that
        // this module does not query the staff tables.
        if ((error as { code?: unknown }).code === NO_SUCH_ROW) {
          throw unprocessable('unknown-staff-member');
        }
        throw error;
      }
      if (flagChanges) {
        await tx.patientRecordVersion.create({
          data: {
            clinicGroupId,
            patientId,
            entityType: 'patient',
            entityId: patientId,
            // Kept with the status, for whoever may read the record's history.
            fieldGroup: 'identity',
            before: { restricted: patient.restricted },
            after: { restricted },
            changedBy,
          },
        });
      }
      await this.audit.record(ctx, tx, {
        action: 'patient:restrict',
        resourceType: 'patient',
        resourceId: patientId,
        ...grant.audit,
      });
      return { restricted, careTeam: wanted, version: version + 1 };
    });
  }
}
