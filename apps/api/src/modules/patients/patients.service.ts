import { randomInt } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  id as uuid,
  localDate,
  type AddInsurancePolicyRequest,
  type InsurancePolicy,
  type Page,
  type PageQuery,
  type PatientContactFields,
  type PatientContactKind,
  type PatientContacts,
  type PatientDemographics,
  type PatientHistoryResponse,
  type PatientIdentity,
  type PatientInsurance,
  type PatientRecord,
  type PatientRecordAuthor,
  type PatientRecordEntity,
  type PatientSearchRequest,
  type PatientSummary,
  type Payer,
  type RegisterAtClinicRequest,
  type RegisterPatientRequest,
  type UpdateInsurancePolicyRequest,
  type UpdatePatientDemographicsRequest,
  type UpdatePatientIdentityRequest,
} from '@wardline/contracts';
import type {
  Db,
  InsurancePolicy as PolicyRow,
  Patient,
  PatientContact,
  Prisma,
} from '@wardline/db';
import {
  canAtClinic,
  grantFor,
  PATIENT_FIELD_GROUPS,
  pickFieldGroups,
  type PatientFieldGroup,
} from '@wardline/permissions';
import { AuditService } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { conflict, forbidden, notFound, ProblemError, unprocessable } from '../../platform/problem';
import { StaffService } from '../clinics';
import { PatientAccess } from './patient-access';
import { findSamePeople, lockPersonIdentity, searchPatients } from './patients.sql';
import { accountOf, changesBetween, RecordChanges, type Fields } from './record-changes';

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

/** The columns each kind of contact fills. The others stay empty. */
const CONTACT_COLUMNS = {
  phone: ['phone'],
  email: ['email'],
  address: ['line1', 'line2', 'city', 'region', 'postalCode'],
  emergency: ['name', 'relationship', 'phone'],
} as const satisfies Record<PatientContactKind, readonly (keyof PatientContact)[]>;

function contactOf<K extends PatientContactKind>(kind: K, row: PatientContact) {
  const columns: readonly (keyof PatientContact)[] = CONTACT_COLUMNS[kind];
  const fields = Object.fromEntries(columns.map((column) => [column, row[column]]));
  return fields as PatientContactFields[K];
}

const policyFields = (row: PolicyRow) => ({
  payerId: row.payerId,
  memberNumber: row.memberNumber,
  groupNumber: row.groupNumber,
  priority: row.priority,
  validFrom: toLocalDate(row.validFrom),
  validTo: row.validTo && toLocalDate(row.validTo),
});

function policyOf(row: PolicyRow & { payer: InsurancePolicy['payer'] }): InsurancePolicy {
  const { payerId: _, ...fields } = policyFields(row);
  return { id: row.id, payer: row.payer, ...fields };
}

/** A policy as the routes return it. The payer's name stays, also after the payer is removed. */
const WITH_PAYER = { payer: { select: { id: true, code: true, name: true } } } as const;
const LIVE = { deletedAt: null } as const;

const CONTACT = { entityType: 'patient-contact' } as const;
const POLICY = { entityType: 'insurance-policy' } as const;

type ContactColumns = Partial<
  Pick<PatientContact, (typeof CONTACT_COLUMNS)[PatientContactKind][number]>
>;

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Thrown to undo the version step when the patient is already registered at the clinic. */
class AlreadyRegistered extends Error {}

@Injectable()
export class PatientsService {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly audit: AuditService,
    private readonly outbox: Outbox,
    private readonly changes: RecordChanges,
    private readonly staff: StaffService,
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
    const asked = (group: PatientFieldGroup) => groups.includes(group);
    // Not read at all unless it will be shown.
    const wanted = (group: PatientFieldGroup) =>
      asked(group) && grant.allows(PATIENT_FIELD_GROUPS[group]);
    const { shown, withheld } = pickFieldGroups(
      {
        identity: identityOf(patient),
        demographics: demographicsOf(patient),
        contact: wanted('contact') ? await this.contactsOf(tx, patientId) : undefined,
        insurance: wanted('insurance') ? await this.insuranceOf(tx, patientId) : undefined,
        // Nothing is recorded here until allergies have a table.
        allergies: undefined,
      },
      grant.allows,
    );
    const { identity, demographics, contact, insurance } = shown;
    const record: PatientRecord = {
      id: patient.id,
      status: patient.status,
      version: patient.version,
      clinics: patient.clinics
        .map(({ clinic }) => clinic)
        .sort((a, b) => a.name.localeCompare(b.name)),
      ...(identity && asked('identity') && { identity }),
      ...(demographics && asked('demographics') && { demographics }),
      ...(contact && { contact }),
      ...(insurance && { insurance }),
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

  /**
   * Registers a patient of the group at one more clinic, which opens the record to that
   * clinic's staff. The caller cannot read the record yet, so `PatientAccess` has nothing to
   * say here, and these rules stand in for it (D133 to D135):
   *
   * - the caller may register patients at that clinic;
   * - the caller knows the patient's name and date of birth, which the server compares;
   * - the patient is not restricted, and was not merged into another record.
   *
   * Whatever fails after the first rule is the same 404 as an unknown ID. The one exception
   * is an inactive patient, whom the desk is told about once the name and the date fit.
   * Every refusal is recorded, and stays when the transaction rolls back. Doing it twice
   * changes nothing.
   *
   * The audit log calls this `patient:register-at-clinic`, so that "who opened this record to
   * a clinic" is not mixed up with new patients, which need the same permission.
   */
  async registerAt(
    ctx: TenantContext,
    patientId: string,
    { clinicId, ...person }: RegisterAtClinicRequest,
  ): Promise<PatientRecord> {
    const { clinicGroupId } = ctx;
    const attempt = {
      action: 'patient:register-at-clinic',
      resourceType: 'patient',
      resourceId: patientId,
      clinicId,
      outcome: 'denied',
    } as const;
    const subject = subjectOf(ctx.actor);
    if (!subject || !canAtClinic(subject, 'patient:create', clinicId)) {
      await this.audit.record(ctx, this.db.for(ctx), attempt);
      throw forbidden();
    }

    const registering = this.db.transaction(ctx, async (tx) => {
      // The step takes the row lock, so two people who register the same patient run one
      // after the other, and nobody renames or restricts the patient between the check and
      // the new row. Screens that hold the old version reload, because `clinics` changed.
      await tx.patient.updateMany({
        where: { id: patientId, clinicGroupId },
        data: { version: { increment: 1 } },
      });
      const patient = await tx.patient.findFirst({ where: { id: patientId, clinicGroupId } });
      // A merged record is still a patient of this group, so it is loaded, refused like a
      // stranger, and named on the entry.
      const refused = patient && { ...attempt, patientId };
      const known =
        patient !== null &&
        patient.mergedIntoId === null &&
        !patient.restricted &&
        sameName(patient.givenName, person.givenName) &&
        sameName(patient.familyName, person.familyName) &&
        toLocalDate(patient.dateOfBirth) === person.dateOfBirth;
      if (!patient || !refused || !known) {
        // A real patient's own trail shows the attempt. An ID that found nobody is not
        // recorded as a patient.
        await this.audit.recordAlways(ctx, tx, refused ?? attempt);
        throw notFound('patient');
      }
      if (patient.status !== 'active') {
        // The desk has to know why a returning patient cannot be added, so this refusal has
        // a name. It tells them a status that search does not show, and is on record.
        await this.audit.recordAlways(ctx, tx, refused);
        throw unprocessable('patient-inactive');
      }
      const already = await tx.patientClinic.findFirst({ where: { patientId, clinicId } });
      if (already) throw new AlreadyRegistered();

      const row = await tx.patientClinic.create({ data: { clinicGroupId, patientId, clinicId } });
      await tx.patientRecordVersion.create({
        data: {
          clinicGroupId,
          patientId,
          entityType: 'patient-clinic',
          entityId: row.id,
          fieldGroup: 'identity',
          changedBy: accountOf(ctx),
          after: { clinicId },
        },
      });
      await this.audit.record(ctx, tx, {
        action: 'patient:register-at-clinic',
        resourceType: 'patient-clinic',
        resourceId: row.id,
        patientId,
        clinicId,
        fieldGroups: ['identity'],
      });
      await this.outbox.publish(ctx, tx, 'patient.registered', { patientId, clinicId });
    });
    await registering.catch((error: unknown) => {
      if (!(error instanceof AlreadyRegistered)) throw error;
    });
    // The clinic's staff can read the record from here on, and this is the first read.
    return this.read(ctx, patientId);
  }

  updateIdentity(
    ctx: TenantContext,
    patientId: string,
    { version, ...wanted }: UpdatePatientIdentityRequest,
  ): Promise<PatientRecord> {
    return this.edit(ctx, patientId, version, 'patient:update', 'identity', async (tx, patient) => {
      const changes = changesBetween({ ...identityOf(patient) }, wanted);
      if (!changes) return null;
      const { dateOfBirth, ...names } = changes.after;
      const data = { ...names, ...(dateOfBirth && { dateOfBirth: toDate(dateOfBirth) }) };
      await tx.patient.update({
        where: { id: patientId },
        data: data as Prisma.PatientUncheckedUpdateInput,
      });
      return { entityType: 'patient', entityId: patientId, ...changes };
    });
  }

  updateDemographics(
    ctx: TenantContext,
    patientId: string,
    { version, ...wanted }: UpdatePatientDemographicsRequest,
  ): Promise<PatientRecord> {
    const permission = 'patient.demographics:update';
    return this.edit(ctx, patientId, version, permission, 'demographics', async (tx, patient) => {
      const changes = changesBetween({ ...demographicsOf(patient) }, wanted);
      if (!changes) return null;
      await tx.patient.update({ where: { id: patientId }, data: wanted });
      return { entityType: 'patient', entityId: patientId, ...changes };
    });
  }

  /** Sets the one contact of a kind, whether or not there was one. */
  setContact(
    ctx: TenantContext,
    patientId: string,
    kind: PatientContactKind,
    { version, ...sent }: ContactColumns & { version: number },
  ): Promise<PatientRecord> {
    // Only the columns of this kind, whatever else was sent.
    const columns: readonly (keyof ContactColumns)[] = CONTACT_COLUMNS[kind];
    const fields: ContactColumns = Object.fromEntries(
      columns.map((column) => [column, sent[column] ?? null]),
    );
    return this.editContact(ctx, patientId, version, async (tx) => {
      const current = await tx.patientContact.findFirst({ where: { patientId, kind, ...LIVE } });
      if (!current) {
        const data = { clinicGroupId: ctx.clinicGroupId, patientId, kind, ...fields };
        const created = await tx.patientContact.create({ data });
        return { ...CONTACT, entityId: created.id, before: null, after: fields as Fields };
      }
      const changes = changesBetween(contactOf(kind, current) as Fields, fields);
      if (!changes) return null;
      await tx.patientContact.update({ where: { id: current.id }, data: fields });
      return { ...CONTACT, entityId: current.id, ...changes };
    });
  }

  /** The row stays, with `deleted_at` set, and normal reads skip it. */
  removeContact(
    ctx: TenantContext,
    patientId: string,
    kind: PatientContactKind,
    version: number,
  ): Promise<PatientRecord> {
    return this.editContact(ctx, patientId, version, async (tx) => {
      const current = await tx.patientContact.findFirst({ where: { patientId, kind, ...LIVE } });
      if (!current) throw notFound('contact');
      await tx.patientContact.update({
        where: { id: current.id },
        data: { deletedAt: new Date() },
      });
      const before = contactOf(kind, current) as Fields;
      return { ...CONTACT, entityId: current.id, before, after: null };
    });
  }

  addPolicy(
    ctx: TenantContext,
    patientId: string,
    { version, ...wanted }: AddInsurancePolicyRequest,
  ): Promise<PatientRecord> {
    return this.editInsurance(ctx, patientId, version, async (tx) => {
      const payer = await tx.payer.findFirst({ where: { id: wanted.payerId, ...LIVE } });
      if (!payer) throw unprocessable('unknown-payer');
      await this.refuseOverlap(tx, patientId, wanted);
      const created = await tx.insurancePolicy.create({
        data: {
          ...wanted,
          clinicGroupId: ctx.clinicGroupId,
          patientId,
          validFrom: toDate(wanted.validFrom),
          validTo: wanted.validTo ? toDate(wanted.validTo) : null,
        },
      });
      return { ...POLICY, entityId: created.id, before: null, after: policyFields(created) };
    });
  }

  updatePolicy(
    ctx: TenantContext,
    patientId: string,
    policyId: string,
    { version, ...wanted }: UpdateInsurancePolicyRequest,
  ): Promise<PatientRecord> {
    return this.editInsurance(ctx, patientId, version, async (tx) => {
      const current = await this.livePolicy(tx, patientId, policyId);
      const changes = changesBetween(policyFields(current), wanted);
      if (!changes) return null;
      const now = policyFields(current);
      const priority = wanted.priority ?? now.priority;
      const validFrom = wanted.validFrom ?? now.validFrom;
      const validTo = wanted.validTo === undefined ? now.validTo : wanted.validTo;
      if (validTo && validTo < validFrom) throw unprocessable('invalid-period');
      await this.refuseOverlap(tx, patientId, { validFrom, validTo, priority }, policyId);
      await tx.insurancePolicy.update({
        where: { id: policyId },
        data: {
          ...wanted,
          validFrom: toDate(validFrom),
          validTo: validTo ? toDate(validTo) : null,
        },
      });
      return { ...POLICY, entityId: policyId, ...changes };
    });
  }

  /** For a policy that should never have been entered. One that ended gets `validTo`. */
  removePolicy(
    ctx: TenantContext,
    patientId: string,
    policyId: string,
    version: number,
  ): Promise<PatientRecord> {
    return this.editInsurance(ctx, patientId, version, async (tx) => {
      const current = await this.livePolicy(tx, patientId, policyId);
      await tx.insurancePolicy.update({ where: { id: policyId }, data: { deletedAt: new Date() } });
      return { ...POLICY, entityId: policyId, before: policyFields(current), after: null };
    });
  }

  /**
   * The policy that covered the patient on one day, or nothing: the primary one if there is
   * one, else the secondary. Removed policies never count, and ended ones count for the days
   * they covered. For Billing, which asks about the day of a visit. Audited as a read of the
   * insurance group.
   *
   * `date` is the local date of the visit at its clinic, as `YYYY-MM-DD`. The caller works it
   * out from the visit's time and the clinic's time zone: late in the evening the date in UTC
   * is already the next day, and on the last day of a policy that would be the wrong answer.
   */
  async insuranceOn(
    ctx: TenantContext,
    tx: Db,
    patientId: string,
    date: string,
  ): Promise<InsurancePolicy | null> {
    // Asked by our own code, so a wrong date is a mistake there, and is named before Prisma
    // meets a date that does not exist.
    if (!localDate.safeParse(date).success) throw new ProblemError(400, 'invalid-date');
    const grant = await this.access.require(ctx, tx, patientId, 'patient.insurance:read');
    const day = toDate(date);
    const policy = await tx.insurancePolicy.findFirst({
      where: {
        patientId,
        ...LIVE,
        validFrom: { lte: day },
        OR: [{ validTo: null }, { validTo: { gte: day } }],
      },
      // The enum is declared primary first. The service lets one policy of a priority cover a
      // day, but other code can write to the table, and then the answer must still be the same
      // every time: the one that began last.
      orderBy: [{ priority: 'asc' }, { validFrom: 'desc' }, { id: 'asc' }],
      include: WITH_PAYER,
    });
    await this.audit.recordAlways(ctx, tx, {
      action: 'patient.insurance:read',
      resourceType: 'insurance-policy',
      ...(policy && { resourceId: policy.id }),
      fieldGroups: ['insurance'],
      ...grant.audit,
    });
    return policy && policyOf(policy);
  }

  /** The payers that can be chosen for a new policy, by name. Not patient data. */
  async payers(ctx: TenantContext, { cursor, limit }: PageQuery): Promise<Page<Payer>> {
    const [name, id] = cursor ? decodeCursor(cursor, 2) : [];
    if (id !== undefined && !uuid.safeParse(id).success) {
      throw new ProblemError(400, 'invalid-cursor');
    }
    const rows = await this.db.for(ctx).payer.findMany({
      where: {
        ...LIVE,
        ...(name !== undefined && { OR: [{ name: { gt: name } }, { name, id: { gt: id } }] }),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      select: { id: true, code: true, name: true },
    });
    return toPage(rows, limit, (row) => [row.name, row.id]);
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
    // A history row does not say which contact it is about. Removed contacts are asked for
    // too, because their changes stay in the history.
    const contactIds = items.flatMap((row) => (row.fieldGroup === 'contact' ? [row.entityId] : []));
    const contacts =
      contactIds.length === 0
        ? []
        : await db.patientContact.findMany({
            where: { id: { in: contactIds }, patientId },
            select: { id: true, kind: true },
          });
    const kindOf = new Map(contacts.map((contact) => [contact.id, contact.kind]));
    const authorOf = await this.authors(
      ctx,
      db,
      patientId,
      items.map((row) => row.changedBy),
    );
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
        entityType: row.entityType as PatientRecordEntity,
        entityId: row.entityId,
        ...(kindOf.has(row.entityId) && { contactKind: kindOf.get(row.entityId) }),
        changedAt: row.createdAt.toISOString(),
        changedBy: row.changedBy,
        author: authorOf(row.changedBy),
        before: row.before as Record<string, unknown> | null,
        after: row.after as Record<string, unknown> | null,
      })),
    };
  }

  /**
   * Says who is behind each account that changed this record. Clinics owns the names of the
   * staff, and is asked once for the whole page.
   */
  private async authors(
    ctx: TenantContext,
    db: Db,
    patientId: string,
    changedBy: readonly (string | null)[],
  ): Promise<(accountId: string | null) => PatientRecordAuthor> {
    const patient = await db.patient.findFirstOrThrow({
      where: { id: patientId, clinicGroupId: ctx.clinicGroupId },
      select: { accountId: true },
    });
    const others = changedBy.flatMap((accountId) =>
      accountId && accountId !== patient.accountId ? [accountId] : [],
    );
    const names = await this.staff.namesByAccount(ctx, db, others);
    return (accountId) => {
      if (!accountId) return { kind: 'system' };
      if (accountId === patient.accountId) return { kind: 'patient' };
      const name = names.get(accountId);
      return name === undefined ? { kind: 'unknown' } : { kind: 'staff', name };
    };
  }

  /** One edit, and then the record as the caller may see it. */
  private async edit(
    ctx: TenantContext,
    patientId: string,
    version: number,
    permission: 'patient:update' | `patient.${'demographics' | 'contact' | 'insurance'}:update`,
    group: PatientFieldGroup,
    work: Parameters<RecordChanges['apply']>[4],
  ): Promise<PatientRecord> {
    await this.changes.apply(ctx, patientId, version, { permission, group }, work);
    // The answer shows the record, so it is audited as a read of its own.
    return this.read(ctx, patientId);
  }

  private editContact(
    ctx: TenantContext,
    patientId: string,
    version: number,
    work: Parameters<RecordChanges['apply']>[4],
  ) {
    return this.edit(ctx, patientId, version, 'patient.contact:update', 'contact', work);
  }

  private editInsurance(
    ctx: TenantContext,
    patientId: string,
    version: number,
    work: Parameters<RecordChanges['apply']>[4],
  ) {
    return this.edit(ctx, patientId, version, 'patient.insurance:update', 'insurance', work);
  }

  private async contactsOf(tx: Db, patientId: string): Promise<PatientContacts> {
    const rows = await tx.patientContact.findMany({ where: { patientId, ...LIVE } });
    const of = <K extends PatientContactKind>(kind: K) => {
      const row = rows.find((row) => row.kind === kind);
      return row ? contactOf(kind, row) : null;
    };
    return {
      phone: of('phone'),
      email: of('email'),
      address: of('address'),
      emergency: of('emergency'),
    };
  }

  private async insuranceOf(tx: Db, patientId: string): Promise<PatientInsurance> {
    const rows = await tx.insurancePolicy.findMany({
      where: { patientId, ...LIVE },
      orderBy: [{ priority: 'asc' }, { validFrom: 'desc' }, { id: 'asc' }],
      include: WITH_PAYER,
    });
    return { policies: rows.map(policyOf) };
  }

  private async livePolicy(tx: Db, patientId: string, policyId: string): Promise<PolicyRow> {
    const policy = await tx.insurancePolicy.findFirst({
      where: { id: policyId, patientId, ...LIVE },
    });
    if (!policy) throw notFound('insurance-policy');
    return policy;
  }

  /** Two policies of one priority may not cover the same day, or nobody knows which to bill. */
  private async refuseOverlap(
    tx: Db,
    patientId: string,
    {
      priority,
      validFrom,
      validTo,
    }: Pick<AddInsurancePolicyRequest, 'priority' | 'validFrom' | 'validTo'>,
    exceptId?: string,
  ): Promise<void> {
    const overlapping = await tx.insurancePolicy.count({
      where: {
        patientId,
        priority,
        ...LIVE,
        ...(exceptId && { id: { not: exceptId } }),
        ...(validTo && { validFrom: { lte: toDate(validTo) } }),
        OR: [{ validTo: null }, { validTo: { gte: toDate(validFrom) } }],
      },
    });
    if (overlapping > 0) throw conflict('overlapping-policy');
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
