import type { Prisma } from '../src';
import { personName, phoneNumber, streetAddress } from './names';
import type { Random } from './random';
import type { GroupShape } from './shape';

/** Rows per table. The keys are in an order that satisfies the foreign keys. */
export interface Rows {
  clinicGroup: Prisma.ClinicGroupCreateManyInput[];
  clinic: Prisma.ClinicCreateManyInput[];
  account: Prisma.AccountCreateManyInput[];
  staffMember: Prisma.StaffMemberCreateManyInput[];
  staffAssignment: Prisma.StaffAssignmentCreateManyInput[];
  patient: Prisma.PatientCreateManyInput[];
  patientClinic: Prisma.PatientClinicCreateManyInput[];
  patientRecordVersion: Prisma.PatientRecordVersionCreateManyInput[];
}

export const emptyRows = (): Rows => ({
  clinicGroup: [],
  clinic: [],
  account: [],
  staffMember: [],
  staffAssignment: [],
  patient: [],
  patientClinic: [],
  patientRecordVersion: [],
});

const STAFF_SINCE = new Date('2026-01-01');
const LANGUAGES = ['en', 'en', 'en', 'en', 'es', 'es-MX', 'fr', 'pl', 'vi', 'zh'] as const;
const SEXES = ['female', 'female', 'female', 'male', 'male', 'male', 'other', 'unknown'] as const;

/** A day between 1936 and 2024, at midnight UTC, which is how Prisma writes a `date` column. */
const birthDate = (random: Random) =>
  new Date(Date.UTC(random.int(1936, 2024), random.int(0, 11), random.int(1, 28)));

/** `example.com` and everything under it is reserved, so no message can reach a real person. */
export const emailOf = (login: string, group: Pick<GroupShape, 'slug'>) =>
  `${login}@${group.slug}.example.com`;

/**
 * Everything one clinic group owns. It reads nothing from the database and draws only from
 * `random`, so the same shape and seed give the same rows, IDs included.
 */
export function buildGroup(shape: GroupShape, random: Random, passwordHash: string): Rows {
  const rows = emptyRows();
  const clinicGroupId = random.uuid();
  rows.clinicGroup.push({ id: clinicGroupId, slug: shape.slug, name: shape.name });

  const places = random.fork('clinics');
  const clinicIds = shape.clinics.map((clinic) => {
    const id = places.uuid();
    const { areaCode, ...columns } = clinic;
    rows.clinic.push({
      id,
      clinicGroupId,
      ...columns,
      phone: phoneNumber(places, areaCode),
      addressLine: streetAddress(places),
    });
    return id;
  });

  const account = (people: Random, kind: 'staff' | 'operator' | 'patient', login: string) => {
    const id = people.uuid();
    rows.account.push({
      id,
      clinicGroupId,
      kind,
      email: emailOf(login, shape),
      passwordHash,
      status: 'active',
    });
    return id;
  };

  const staff = random.fork('staff');
  for (const person of shape.staff) {
    const name = personName(staff);
    const staffMemberId = staff.uuid();
    const treats = person.roles.some(({ role }) => role === 'physician');
    rows.staffMember.push({
      id: staffMemberId,
      clinicGroupId,
      accountId: account(staff, 'staff', person.login),
      ...name,
      displayName: treats ? `Dr ${name.familyName}` : `${name.givenName} ${name.familyName}`,
    });
    for (const { clinic, role } of person.roles) {
      const clinicId = clinicIds[clinic];
      if (!clinicId) throw new Error(`${shape.slug} has no clinic ${clinic} for ${person.login}`);
      rows.staffAssignment.push({
        id: staff.uuid(),
        clinicGroupId,
        staffMemberId,
        clinicId,
        role,
        startsOn: STAFF_SINCE,
      });
    }
  }

  const operators = random.fork('operators');
  for (const login of shape.operators ?? []) account(operators, 'operator', login);

  const patients = random.fork('patients');
  const recordNumbers = new Set<string>();
  for (let n = 0; n < shape.patients; n += 1) {
    const id = patients.uuid();
    const name = personName(patients);
    let recordNumber: string;
    do recordNumber = `P${String(patients.int(0, 99_999_999)).padStart(8, '0')}`;
    while (recordNumbers.has(recordNumber));
    recordNumbers.add(recordNumber);
    const login = shape.portalLogins?.[n];
    const patient = {
      id,
      clinicGroupId,
      recordNumber,
      ...name,
      preferredName: patients.chance(0.15) ? name.givenName.slice(0, 3) : null,
      dateOfBirth: birthDate(patients),
      sex: patients.pick(SEXES),
      language: patients.pick(LANGUAGES),
      accountId: login ? account(patients, 'patient', login) : null,
    };
    rows.patient.push(patient);

    // In turn, so every clinic has some. One in ten is also known at the next clinic.
    const home = n % clinicIds.length;
    const known = new Set([home, patients.chance(0.1) ? (home + 1) % clinicIds.length : home]);
    for (const clinic of known) {
      const clinicId = clinicIds[clinic];
      if (!clinicId) throw new Error(`${shape.slug} has patients and no clinic`);
      rows.patientClinic.push({ id: patients.uuid(), clinicGroupId, patientId: id, clinicId });
    }

    // What registering a patient writes to the history: one entry per field group.
    const { preferredName, sex, language } = patient;
    const dateOfBirth = patient.dateOfBirth.toISOString().slice(0, 10);
    const first = { clinicGroupId, patientId: id, entityType: 'patient', entityId: id };
    rows.patientRecordVersion.push(
      {
        ...first,
        id: patients.uuid(),
        fieldGroup: 'identity',
        after: { recordNumber, ...name, preferredName, dateOfBirth },
      },
      { ...first, id: patients.uuid(), fieldGroup: 'demographics', after: { sex, language } },
    );
  }

  return rows;
}
