import { Injectable } from '@nestjs/common';
import type { PatientDemographics, PatientIdentity, PatientRecord } from '@wardline/contracts';
import type { Db, Patient } from '@wardline/db';
import {
  PATIENT_FIELD_GROUPS,
  pickFieldGroups,
  type PatientFieldGroup,
} from '@wardline/permissions';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { PatientAccess } from './patient-access';

const GROUPS = Object.keys(PATIENT_FIELD_GROUPS) as PatientFieldGroup[];

// Prisma hands a `date` column over as midnight UTC, so both directions stay in UTC and the
// day never shifts with the server's time zone.
const toLocalDate = (date: Date) => date.toISOString().slice(0, 10);

function identityOf(patient: Patient): PatientIdentity {
  const { recordNumber, givenName, familyName, preferredName } = patient;
  const dateOfBirth = toLocalDate(patient.dateOfBirth);
  return { recordNumber, givenName, familyName, preferredName, dateOfBirth };
}

const demographicsOf = ({ sex, language }: Patient): PatientDemographics => ({ sex, language });

@Injectable()
export class PatientsService {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly audit: AuditService,
  ) {}

  /**
   * The audited read. Returns the field groups the caller may see and names the rest, and
   * records what was shown before it returns (ADR 4). Other domains call this instead of
   * reading the tables. Pass `groups` to load, show and record less than the whole record.
   */
  async open(
    ctx: TenantContext,
    tx: Db,
    patientId: string,
    groups: readonly PatientFieldGroup[] = GROUPS,
  ): Promise<PatientRecord> {
    const grant = await this.access.require(ctx, tx, patientId, 'patient:read');
    const patient = await tx.patient.findUniqueOrThrow({
      where: { id: patientId },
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
    await this.audit.record(ctx, tx, {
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
}
