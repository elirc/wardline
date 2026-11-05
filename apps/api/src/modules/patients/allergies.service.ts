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
import { conflict, notFound, ProblemError } from '../../platform/problem';
import { PatientAccess } from './patient-access';
import { accountOf, RecordChanges } from './record-changes';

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

const UPDATE = { permission: 'patient.allergies:update', group: 'allergies' } as const;

/** `RecordChanges.apply` returns only after `work` ran, so the row is there. */
function written(row: AllergyRow | undefined): AllergyRow {
  if (!row) throw new Error('The allergy was not written');
  return row;
}

/**
 * Allergies as staff typed them. Nothing here reads the text, compares it with anything or
 * suggests anything. A row is added or voided, never edited.
 *
 * Both changes go through `RecordChanges` like every other edit of the record, so they wait
 * for the patient's lock and move the record's version. They send no version of their own:
 * two people who each add an allergy should both succeed.
 */
@Injectable()
export class AllergiesService {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly audit: AuditService,
    private readonly changes: RecordChanges,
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
    const { substance, reaction = null, severity } = request;
    let row: AllergyRow | undefined;
    await this.changes.apply(ctx, patientId, null, UPDATE, async (tx) => {
      row = await tx.allergy.create({
        data: {
          clinicGroupId: ctx.clinicGroupId,
          patientId,
          substance,
          reaction,
          severity,
          recordedBy: accountOf(ctx),
        },
      });
      return {
        entityType: 'allergy',
        entityId: row.id,
        before: null,
        after: { substance, reaction, severity, status: row.status },
      };
    });
    return allergyOf(written(row));
  }

  /**
   * Takes an allergy off the active list. The row, who voided it and why all stay.
   *
   * This works on an inactive patient too, unlike recording: an entry that was made in error
   * has to be correctable on any record.
   */
  async void(
    ctx: TenantContext,
    allergyId: string,
    { status, reason }: VoidAllergyRequest,
  ): Promise<Allergy> {
    const { clinicGroupId } = ctx;
    const db = this.db.for(ctx);
    // Only to learn whose allergy it is. The patient is checked, and the row read again
    // under the patient's lock, below.
    const found = await db.allergy.findFirst({ where: { id: allergyId, clinicGroupId } });
    if (!found) {
      // Like a patient that is not the caller's: on record as the ID that was asked for.
      await this.audit.recordAlways(ctx, db, {
        action: 'patient.allergies:update',
        resourceType: 'allergy',
        resourceId: allergyId,
        outcome: 'denied',
      });
      throw notFound('allergy');
    }

    let row: AllergyRow | undefined;
    const anyStatus = { ...UPDATE, whenInactive: 'allowed' } as const;
    await this.changes.apply(ctx, found.patientId, null, anyStatus, async (tx) => {
      // Somebody else may have voided it since the read above. Then no row matches any more.
      const { count } = await tx.allergy.updateMany({
        where: { id: allergyId, status: 'active' },
        data: { status, voidedBy: accountOf(ctx), voidedAt: new Date(), voidReason: reason },
      });
      if (count === 0) throw conflict('allergy-not-active');
      row = await tx.allergy.findUniqueOrThrow({ where: { id: allergyId } });
      return {
        entityType: 'allergy',
        entityId: allergyId,
        before: { status: 'active' },
        after: { status, voidReason: reason },
      };
    });
    return allergyOf(written(row));
  }
}
