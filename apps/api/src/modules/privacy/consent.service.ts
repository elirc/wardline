import { Injectable } from '@nestjs/common';
import {
  consentKind,
  type ConsentListQuery,
  type ConsentListResponse,
  type ConsentRecord,
  type RecordConsentRequest,
} from '@wardline/contracts';
import type { ConsentKind, Db } from '@wardline/db';
import { AuditService, type AuditEntry } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { currentConsent, insertConsent, listConsents, type ConsentRow } from './consents.sql';

/**
 * A patient the caller has already checked, with the permission of its own route. Privacy is
 * a foundation domain and calls nobody (docs/domain-map.md, rule 5), so the answer of
 * `PatientAccess.require` is passed in. It has this shape.
 */
export interface CheckedPatient {
  patientId: string;
  audit: Pick<AuditEntry, 'patientId' | 'clinicId' | 'breakGlassGrantId'>;
}

/** Whether a patient agrees to one thing right now. */
export interface ConsentAnswer {
  given: boolean;
  /** The row that says so. Empty when nothing was ever recorded, which means not given. */
  consentId: string | null;
}

const KIND_ORDER = consentKind.options;

function toRecord({ effectiveAt, recordedAt, ...row }: ConsentRow): ConsentRecord {
  return {
    ...row,
    effectiveAt: effectiveAt.toISOString(),
    recordedAt: recordedAt.toISOString(),
  };
}

@Injectable()
export class ConsentService {
  constructor(private readonly audit: AuditService) {}

  /**
   * For other domains that have a rule to apply, such as "send no SMS without consent". It
   * checks no access and records nothing, because the answer decides something and is not
   * shown to anyone. To show consents to a person, use `list`.
   */
  async current(
    ctx: TenantContext,
    tx: Db,
    patientId: string,
    kind: ConsentKind,
  ): Promise<ConsentAnswer> {
    const row = await currentConsent(tx, ctx.clinicGroupId, patientId, kind);
    return { given: row?.status === 'given', consentId: row?.id ?? null };
  }

  /**
   * The current record of each kind, or every record with `history`. The read stays on
   * record whatever becomes of the caller's transaction (ADR 4).
   */
  async list(
    ctx: TenantContext,
    tx: Db,
    patient: CheckedPatient,
    { history }: ConsentListQuery,
  ): Promise<ConsentListResponse> {
    const rows = await listConsents(tx, ctx.clinicGroupId, patient.patientId);
    const shown = history
      ? rows
      : rows
          .filter((row) => row.current)
          .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
    await this.audit.recordAlways(ctx, tx, {
      action: 'consent:read',
      resourceType: 'consent',
      resourceIds: shown.map((row) => row.id),
      ...patient.audit,
    });
    return { items: shown.map(toRecord) };
  }

  /**
   * Adds a record. Nothing is ever changed: a withdrawal is a new record. It needs a
   * transaction, so that the record and its audit entry are written together.
   */
  async record(
    ctx: TenantContext,
    tx: Db,
    patient: CheckedPatient,
    request: RecordConsentRequest,
  ): Promise<ConsentRecord> {
    // Only a client outside a transaction can start one. Without one, a failed audit entry
    // would leave a consent that nobody can remove.
    if ('$transaction' in tx) throw new Error('Recording a consent needs a transaction');
    const { clinicGroupId, actor } = ctx;
    const { patientId } = patient;
    const id = await insertConsent(tx, {
      ...request,
      clinicGroupId,
      patientId,
      recordedBy: 'accountId' in actor ? actor.accountId : null,
    });
    await this.audit.record(ctx, tx, {
      action: 'consent:record',
      resourceType: 'consent',
      resourceId: id,
      ...patient.audit,
    });
    // Read back with the others, because whether it counts depends on them.
    const rows = await listConsents(tx, clinicGroupId, patientId);
    return toRecord(rows.find((row) => row.id === id)!);
  }
}
