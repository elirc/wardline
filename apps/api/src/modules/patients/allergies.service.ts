import { Injectable } from '@nestjs/common';
import {
  id as uuid,
  type Allergy,
  type Page,
  type PageQuery,
  type RecordAllergyRequest,
  type VoidAllergyRequest,
} from '@wardline/contracts';
import type { Allergy as AllergyRow, Db } from '@wardline/db';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { conflict, notFound, ProblemError, unprocessable } from '../../platform/problem';
import { PatientAccess } from './patient-access';
import { accountOf } from './record-changes';

export function allergyOf(row: AllergyRow): Allergy {
  const { id, patientId, substance, reaction, severity, status, recordedBy } = row;
  return {
    id,
    patientId,
    substance,
    reaction,
    severity,
    status,
    recordedAt: row.createdAt.toISOString(),
    recordedBy,
    voidedAt: row.voidedAt?.toISOString() ?? null,
    voidedBy: row.voidedBy,
    voidReason: row.voidReason,
  };
}

/** A patient's active allergies, oldest first. The caller checks access and audits the read. */
export async function activeAllergies(
  ctx: TenantContext,
  db: Db,
  patientId: string,
): Promise<Allergy[]> {
  const rows = await db.allergy.findMany({
    where: { patientId, clinicGroupId: ctx.clinicGroupId, status: 'active' },
    orderBy: { id: 'asc' },
  });
  return rows.map(allergyOf);
}

/**
 * Allergies as staff typed them. Nothing here reads the text, compares it with anything or
 * suggests anything. A row is added or voided, never edited.
 */
@Injectable()
export class AllergiesService {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly audit: AuditService,
  ) {}

  /** Every allergy of one patient, newest first, the voided ones too. */
  async list(
    ctx: TenantContext,
    patientId: string,
    { cursor, limit }: PageQuery,
  ): Promise<Page<Allergy>> {
    const db = this.db.for(ctx);
    const grant = await this.access.require(ctx, db, patientId, 'patient.allergies:read');
    const [before] = cursor ? decodeCursor(cursor, 1) : [];
    if (before !== undefined && !uuid.safeParse(before).success) {
      throw new ProblemError(400, 'invalid-cursor');
    }
    const rows = await db.allergy.findMany({
      where: { patientId, ...(before && { id: { lt: before } }) },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const { items, nextCursor } = toPage(rows, limit, (row) => [row.id]);
    await this.audit.record(ctx, db, {
      action: 'patient.allergies:read',
      resourceType: 'allergy',
      resourceIds: items.map((row) => row.id),
      fieldGroups: ['allergies'],
      ...grant.audit,
    });
    return { items: items.map(allergyOf), nextCursor };
  }

  /** Adds one allergy, with its first history row and the audit entry, in one transaction. */
  async record(
    ctx: TenantContext,
    patientId: string,
    request: RecordAllergyRequest,
  ): Promise<Allergy> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const grant = await this.access.require(ctx, tx, patientId, 'patient.allergies:update');
      const patient = await tx.patient.findUniqueOrThrow({ where: { id: patientId } });
      if (patient.status !== 'active') throw unprocessable('patient-inactive');

      const { substance, reaction = null, severity } = request;
      const recordedBy = accountOf(ctx);
      const row = await tx.allergy.create({
        data: { clinicGroupId, patientId, substance, reaction, severity, recordedBy },
      });
      await tx.patientRecordVersion.create({
        data: {
          clinicGroupId,
          patientId,
          entityType: 'allergy',
          entityId: row.id,
          fieldGroup: 'allergies',
          changedBy: recordedBy,
          after: { substance, reaction, severity, status: row.status },
        },
      });
      await this.audit.record(ctx, tx, {
        action: 'patient.allergies:update',
        resourceType: 'allergy',
        resourceId: row.id,
        fieldGroups: ['allergies'],
        ...grant.audit,
      });
      return allergyOf(row);
    });
  }

  /** Takes an allergy off the active list. The row, who voided it and why all stay. */
  async void(
    ctx: TenantContext,
    allergyId: string,
    { status, reason }: VoidAllergyRequest,
  ): Promise<Allergy> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const found = await tx.allergy.findFirst({ where: { id: allergyId, clinicGroupId } });
      if (!found) {
        // Like a patient that is not the caller's: on record as the ID that was asked for.
        await this.audit.recordAlways(ctx, tx, {
          action: 'patient.allergies:update',
          resourceType: 'allergy',
          resourceId: allergyId,
          outcome: 'denied',
        });
        throw notFound('allergy');
      }
      const { patientId } = found;
      const grant = await this.access.require(ctx, tx, patientId, 'patient.allergies:update');

      const voidedBy = accountOf(ctx);
      // Somebody else may have voided it since the read above. Then no row matches any more.
      const { count } = await tx.allergy.updateMany({
        where: { id: allergyId, status: 'active' },
        data: { status, voidedBy, voidedAt: new Date(), voidReason: reason },
      });
      if (count === 0) throw conflict('allergy-not-active');
      await tx.patientRecordVersion.create({
        data: {
          clinicGroupId,
          patientId,
          entityType: 'allergy',
          entityId: allergyId,
          fieldGroup: 'allergies',
          changedBy: voidedBy,
          before: { status: found.status },
          after: { status, voidReason: reason },
        },
      });
      await this.audit.record(ctx, tx, {
        action: 'patient.allergies:update',
        resourceType: 'allergy',
        resourceId: allergyId,
        fieldGroups: ['allergies'],
        ...grant.audit,
      });
      return allergyOf(await tx.allergy.findUniqueOrThrow({ where: { id: allergyId } }));
    });
  }
}
