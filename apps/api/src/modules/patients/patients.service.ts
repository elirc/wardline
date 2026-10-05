import { randomInt } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  id as uuid,
  type Page,
  type PageQuery,
  type PatientDemographics,
  type PatientHistoryResponse,
  type PatientIdentity,
  type PatientRecord,
  type PatientSearchRequest,
  type PatientSummary,
  type RegisterPatientRequest,
  type UpdatePatientDemographicsRequest,
  type UpdatePatientIdentityRequest,
} from '@wardline/contracts';
import type { Db, Patient, Prisma } from '@wardline/db';
import {
  canAtClinic,
  grantFor,
  PATIENT_FIELD_GROUPS,
  pickFieldGroups,
  type PatientFieldGroup,
  type Permission,
} from '@wardline/permissions';
import { AuditService } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { conflict, forbidden, ProblemError, unprocessable } from '../../platform/problem';
import { PatientAccess } from './patient-access';
import { findSamePeople, lockPersonIdentity, searchPatients } from './patients.sql';

const GROUPS = Object.keys(PATIENT_FIELD_GROUPS) as PatientFieldGroup[];

// Prisma hands a `date` column over as midnight UTC, so both directions stay in UTC and the
// day never shifts with the server's time zone.
const toDate = (date: string) => new Date(`${date}T00:00:00.000Z`);
const toLocalDate = (date: Date) => date.toISOString().slice(0, 10);

function identityOf(patient: Patient): PatientIdentity {
  const { recordNumber, givenName, familyName, preferredName } = patient;
  const dateOfBirth = toLocalDate(patient.dateOfBirth);
  return { recordNumber, givenName, familyName, preferredName, dateOfBirth };
}

const demographicsOf = ({ sex, language }: Patient): PatientDemographics => ({ sex, language });

type Fields = Record<string, string | null>;

/** The fields that differ, as the history keeps them. */
function changesBetween(current: Fields, wanted: Partial<Fields>) {
  const before: Fields = {};
  const after: Fields = {};
  for (const [name, value] of Object.entries(wanted)) {
    if (value === undefined || value === current[name]) continue;
    before[name] = current[name] ?? null;
    after[name] = value;
  }
  return Object.keys(after).length > 0 ? { before, after } : null;
}

@Injectable()
export class PatientsService {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly audit: AuditService,
    private readonly outbox: Outbox,
  ) {}

  /**
   * The audited read. Returns the field groups the caller may see and names the rest, and
   * records what was shown (ADR 4). Other domains call this instead of reading the tables.
   * Inside a transaction the read is recorded with the commit, or after the rollback, so a
   * caller may use the record in an error. Pass `groups` to load, show and record less.
   */
  async open(
    ctx: TenantContext,
    tx: Db,
    patientId: string,
    groups: readonly PatientFieldGroup[] = GROUPS,
  ): Promise<PatientRecord> {
    const grant = await this.access.require(ctx, tx, patientId, 'patient:read');
    const patient = await tx.patient.findFirstOrThrow({
      where: { id: patientId, clinicGroupId: ctx.clinicGroupId },
      // Clinic names are Clinics' data, read here through the registration rows.
      include: { clinics: { select: { clinic: { select: { id: true, name: true } } } } },
    });
    const { shown, withheld } = pickFieldGroups(
      {
        identity: identityOf(patient),
        demographics: demographicsOf(patient),
        // Nothing is recorded in these until their own tables arrive.
        contact: undefined,
        insurance: undefined,
        allergies: undefined,
      },
      grant.allows,
    );
    const asked = (group: PatientFieldGroup) => groups.includes(group);
    const { identity, demographics } = shown;
    const record: PatientRecord = {
      id: patient.id,
      status: patient.status,
      version: patient.version,
      clinics: patient.clinics
        .map(({ clinic }) => clinic)
        .sort((a, b) => a.name.localeCompare(b.name)),
      ...(identity && asked('identity') && { identity }),
      ...(demographics && asked('demographics') && { demographics }),
      withheld: withheld.filter(asked),
    };
    await this.audit.recordAlways(ctx, tx, {
      action: 'patient:read',
      resourceType: 'patient',
      resourceId: patientId,
      fieldGroups: GROUPS.filter((group) => group in record),
      ...grant.audit,
    });
    return record;
  }

  /** `open`, for a request that has no transaction of its own. */
  read(ctx: TenantContext, patientId: string): Promise<PatientRecord> {
    return this.open(ctx, this.db.for(ctx), patientId);
  }

  async search(ctx: TenantContext, request: PatientSearchRequest): Promise<Page<PatientSummary>> {
    const subject = subjectOf(ctx.actor);
    const reach = subject && grantFor(subject, 'patient:search');
    if (!reach || (!reach.group && reach.clinicIds.length === 0)) throw forbidden();

    const db = this.db.for(ctx);
    const [after] = request.cursor ? decodeCursor(request.cursor, 1) : [];
    if (after !== undefined && !uuid.safeParse(after).success) {
      throw new ProblemError(400, 'invalid-cursor');
    }
    const rows = await searchPatients(db, {
      clinicGroupId: ctx.clinicGroupId,
      clinicIds: reach.group ? null : reach.clinicIds,
      words: (request.query ?? '').toLowerCase().split(/\s+/).filter(Boolean),
      dateOfBirth: request.dateOfBirth,
      recordNumber: request.recordNumber?.toUpperCase(),
      after,
      limit: request.limit + 1,
    });
    const found = toPage(rows, request.limit, (row) => [row.id]);
    await this.audit.record(ctx, db, {
      action: 'patient:search',
      resourceType: 'patient',
      resourceIds: found.items.map((row) => row.id),
    });
    return {
      nextCursor: found.nextCursor,
      items: found.items.map(({ givenName, familyName, ...row }) => ({
        ...row,
        name: `${givenName} ${familyName}`,
      })),
    };
  }

  async register(ctx: TenantContext, request: RegisterPatientRequest): Promise<PatientRecord> {
    const { clinicId, confirmNew, ...person } = request;
    const { clinicGroupId } = ctx;
    const subject = subjectOf(ctx.actor);
    if (!subject || !canAtClinic(subject, 'patient:create', clinicId)) {
      await this.audit.record(ctx, this.db.for(ctx), {
        action: 'patient:create',
        resourceType: 'patient',
        clinicId,
        outcome: 'denied',
      });
      throw forbidden();
    }

    const outcome = await this.db.transaction(ctx, async (tx) => {
      await lockPersonIdentity(tx, clinicGroupId, person);
      if (!confirmNew) {
        const duplicates = await findSamePeople(tx, clinicGroupId, person);
        if (duplicates.length > 0) return { duplicates };
      }
      const patient = await tx.patient.create({
        data: {
          ...person,
          clinicGroupId,
          dateOfBirth: toDate(person.dateOfBirth),
          recordNumber: await this.unusedRecordNumber(tx),
        },
      });
      const patientId = patient.id;
      await tx.patientClinic.create({ data: { clinicGroupId, patientId, clinicId } });
      const firstVersion = { clinicGroupId, patientId, entityType: 'patient', entityId: patientId };
      const changedBy = accountOf(ctx);
      await tx.patientRecordVersion.createMany({
        data: [
          { ...firstVersion, changedBy, fieldGroup: 'identity', after: identityOf(patient) },
          {
            ...firstVersion,
            changedBy,
            fieldGroup: 'demographics',
            after: demographicsOf(patient),
          },
        ],
      });
      await this.audit.record(ctx, tx, {
        action: 'patient:create',
        resourceType: 'patient',
        resourceId: patientId,
        patientId,
        clinicId,
        fieldGroups: ['identity', 'demographics'],
      });
      await this.outbox.publish(ctx, tx, 'patient.registered', { patientId, clinicId });
      return { patientId };
    });

    if ('duplicates' in outcome) {
      // The answer names existing patients, which makes it a search result.
      await this.audit.record(ctx, this.db.for(ctx), {
        action: 'patient:search',
        resourceType: 'patient',
        resourceIds: outcome.duplicates,
      });
      throw new ProblemError(409, 'possible-duplicate', undefined, undefined, {
        patientIds: outcome.duplicates,
      });
    }
    return this.read(ctx, outcome.patientId);
  }

  updateIdentity(
    ctx: TenantContext,
    patientId: string,
    { version, ...wanted }: UpdatePatientIdentityRequest,
  ): Promise<PatientRecord> {
    return this.change(ctx, patientId, version, {
      permission: 'patient:update',
      group: 'identity',
      current: (patient) => ({ ...identityOf(patient) }),
      data: ({ dateOfBirth, ...names }) => ({
        ...names,
        ...(dateOfBirth && { dateOfBirth: toDate(dateOfBirth) }),
      }),
      wanted,
    });
  }

  updateDemographics(
    ctx: TenantContext,
    patientId: string,
    { version, ...wanted }: UpdatePatientDemographicsRequest,
  ): Promise<PatientRecord> {
    return this.change(ctx, patientId, version, {
      permission: 'patient.demographics:update',
      group: 'demographics',
      current: (patient) => ({ ...demographicsOf(patient) }),
      data: (fields) => fields,
      wanted,
    });
  }

  /** Past changes, newest first, without the field groups the caller may not read. */
  async history(
    ctx: TenantContext,
    patientId: string,
    { cursor, limit }: PageQuery,
  ): Promise<PatientHistoryResponse> {
    const db = this.db.for(ctx);
    const grant = await this.access.require(ctx, db, patientId, 'patient.history:read');
    const visible = GROUPS.filter((group) => grant.allows(PATIENT_FIELD_GROUPS[group]));
    const [before] = cursor ? decodeCursor(cursor, 1) : [];
    if (before !== undefined && !uuid.safeParse(before).success) {
      throw new ProblemError(400, 'invalid-cursor');
    }
    const rows = await db.patientRecordVersion.findMany({
      where: { patientId, fieldGroup: { in: visible }, ...(before && { id: { lt: before } }) },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const { items, nextCursor } = toPage(rows, limit, (row) => [row.id]);
    await this.audit.record(ctx, db, {
      action: 'patient.history:read',
      resourceType: 'patient-record-version',
      resourceIds: items.map((row) => row.id),
      fieldGroups: visible.filter((group) => items.some((row) => row.fieldGroup === group)),
      ...grant.audit,
    });
    return {
      nextCursor,
      withheld: GROUPS.filter((group) => !visible.includes(group)),
      items: items.map((row) => ({
        id: row.id,
        fieldGroup: row.fieldGroup as PatientFieldGroup,
        changedAt: row.createdAt.toISOString(),
        changedBy: row.changedBy,
        before: row.before as Record<string, unknown> | null,
        after: row.after as Record<string, unknown> | null,
      })),
    };
  }

  /** Changes one field group, keeps the old values, and audits it, all in one transaction. */
  private async change<W extends Partial<Fields>>(
    ctx: TenantContext,
    patientId: string,
    version: number,
    edit: {
      permission: Permission;
      group: PatientFieldGroup;
      current: (patient: Patient) => Fields;
      data: (changed: W) => Prisma.PatientUpdateManyMutationInput;
      wanted: W;
    },
  ): Promise<PatientRecord> {
    await this.db.transaction(ctx, async (tx) => {
      const grant = await this.access.require(ctx, tx, patientId, edit.permission);
      const patient = await tx.patient.findUniqueOrThrow({ where: { id: patientId } });
      if (patient.version !== version) throw conflict('outdated-version');
      if (patient.status !== 'active') throw unprocessable('patient-inactive');
      const changes = changesBetween(edit.current(patient), edit.wanted);
      if (!changes) return;

      // Somebody else may have saved since the read above. Then no row matches any more.
      const { count } = await tx.patient.updateMany({
        where: { id: patientId, version },
        data: { ...edit.data(changes.after as W), version: { increment: 1 } },
      });
      if (count === 0) throw conflict('outdated-version');
      await tx.patientRecordVersion.create({
        data: {
          clinicGroupId: ctx.clinicGroupId,
          patientId,
          entityType: 'patient',
          entityId: patientId,
          fieldGroup: edit.group,
          changedBy: accountOf(ctx),
          ...changes,
        },
      });
      await this.audit.record(ctx, tx, {
        action: edit.permission,
        resourceType: 'patient',
        resourceId: patientId,
        fieldGroups: [edit.group],
        ...grant.audit,
      });
    });
    // The answer shows the record, so it is audited as a read of its own.
    return this.read(ctx, patientId);
  }

  /** "P" and eight digits, drawn at random so that it says nothing about the group's size. */
  private async unusedRecordNumber(tx: Db): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const recordNumber = `P${String(randomInt(100_000_000)).padStart(8, '0')}`;
      if ((await tx.patient.count({ where: { recordNumber } })) === 0) return recordNumber;
    }
    throw new Error('No unused record number after five draws');
  }
}

function accountOf({ actor }: TenantContext): string | null {
  return 'accountId' in actor ? actor.accountId : null;
}
