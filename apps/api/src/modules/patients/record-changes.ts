import { Injectable } from '@nestjs/common';
import type { Db, Patient } from '@wardline/db';
import type { PatientFieldGroup, Permission } from '@wardline/permissions';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { conflict, unprocessable } from '../../platform/problem';
import { PatientAccess } from './patient-access';

/** Field values as the history keeps them. Dates are `YYYY-MM-DD`. */
export type Fields = Record<string, string | null>;

/** What one edit did to one row. `before` is empty for a new row, `after` for a removed one. */
export interface RecordChange {
  /** Also the resource type in the audit log, such as `patient-contact` or `allergy`. */
  entityType: string;
  entityId: string;
  before: Fields | null;
  after: Fields | null;
}

/** The fields that differ, or nothing when none does. */
export function changesBetween(current: Fields, wanted: Partial<Fields>) {
  const before: Fields = {};
  const after: Fields = {};
  for (const [name, value] of Object.entries(wanted)) {
    if (value === undefined || value === current[name]) continue;
    before[name] = current[name] ?? null;
    after[name] = value;
  }
  return Object.keys(after).length > 0 ? { before, after } : null;
}

export function accountOf({ actor }: TenantContext): string | null {
  return 'accountId' in actor ? actor.accountId : null;
}

/** Thrown to undo the version step when an edit turns out to change nothing. */
class Unchanged extends Error {}

/** Everything that the edits of a patient record have in common. */
@Injectable()
export class RecordChanges {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly audit: AuditService,
  ) {}

  /**
   * Runs one edit of one field group in a transaction: the access check, the record's
   * version, `work`, the history row and the audit row. `work` makes the change and returns
   * it, or nothing if the record already says what was asked.
   *
   * The version step locks the patient, so edits of one record run one after another, and
   * `work` can check a rule that spans several rows without a second request slipping in.
   *
   * `version` is the one the caller read. Pass `null` for a change that adds to the record
   * and overwrites nothing that somebody else may have saved: it still takes the lock and
   * moves the version, and it never answers `outdated-version`.
   */
  async apply(
    ctx: TenantContext,
    patientId: string,
    version: number | null,
    edit: {
      permission: Permission;
      group: PatientFieldGroup;
      /** For a correction that an inactive record must still take. */
      whenInactive?: 'allowed';
    },
    work: (tx: Db, patient: Patient) => Promise<RecordChange | null>,
  ): Promise<void> {
    const run = this.db.transaction(ctx, async (tx) => {
      const grant = await this.access.require(ctx, tx, patientId, edit.permission);
      // Somebody else may have saved since the caller read the record. Then no row matches.
      const { count } = await tx.patient.updateMany({
        where: { id: patientId, ...(version !== null && { version }) },
        data: { version: { increment: 1 } },
      });
      if (count === 0) throw conflict('outdated-version');
      const patient = await tx.patient.findUniqueOrThrow({ where: { id: patientId } });
      if (patient.status !== 'active' && edit.whenInactive !== 'allowed') {
        throw unprocessable('patient-inactive');
      }

      const change = await work(tx, patient);
      if (!change) throw new Unchanged();
      const { entityType, entityId, before, after } = change;
      await tx.patientRecordVersion.create({
        data: {
          clinicGroupId: ctx.clinicGroupId,
          patientId,
          entityType,
          entityId,
          fieldGroup: edit.group,
          changedBy: accountOf(ctx),
          ...(before && { before }),
          ...(after && { after }),
        },
      });
      await this.audit.record(ctx, tx, {
        action: edit.permission,
        resourceType: entityType,
        resourceId: entityId,
        fieldGroups: [edit.group],
        ...grant.audit,
      });
    });
    await run.catch((error: unknown) => {
      if (!(error instanceof Unchanged)) throw error;
    });
  }
}
