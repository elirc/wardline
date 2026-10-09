import type { Prisma } from '../src';
import { personName, phoneNumber, streetAddress } from './names';
import { stableId } from './ids';
import { createRandom, type Random } from './random';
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

/** A day from 1936 on, at midnight UTC, which is how Prisma writes a `date` column. */
const birthDate = (random: Random, latestYear: number) =>
  new Date(Date.UTC(random.int(1936, latestYear), random.int(0, 11), random.int(1, 28)));

/** The generator for one row, by a key such as `staff/nurse`. */
export type RandomFor = (key: string) => Random;

/** `example.com` and everything under it is reserved, so no message can reach a real person. */
export const emailOf = (login: string, group: Pick<GroupShape, 'slug'>) =>
  `${login}@${group.slug}.example.com`;

/**
 * Everything one clinic group owns. It reads nothing from the database, so the same shape and
 * seed give the same rows.
 *
 * Two things keep a later change to this file from disturbing a database that is already
 * seeded. An ID comes from the row's name (`stableId`), never from the generator. And every
 * row draws from a generator of its own, so one more drawn value changes that row's new
 * values and nobody else's.
 */
export function buildGroup(
  shape: GroupShape,
  seed: string,
  passwordHash: string,
  randomFor: RandomFor = (key) => createRandom(`${seed}/${shape.slug}/${key}`),
): Rows {
  const rows = emptyRows();
  /** `id('patient', '17')` is the ID of `patient:north-shore:17`. */
  const id = (kind: string, key?: string, tick?: number) =>
    stableId(seed, [kind, shape.slug, key].filter(Boolean).join(':'), tick);
  const clinicGroupId = id('group');
  rows.clinicGroup.push({ id: clinicGroupId, slug: shape.slug, name: shape.name });

  const clinicIds = shape.clinics.map((clinic) => {
    const random = randomFor(`clinic/${clinic.name}`);
    const clinicId = id('clinic', clinic.name);
    const { areaCode, ...columns } = clinic;
    rows.clinic.push({
      id: clinicId,
      clinicGroupId,
      ...columns,
      phone: phoneNumber(random, areaCode),
      addressLine: streetAddress(random),
    });
    return clinicId;
  });
  const clinicAt = (position: number, whose: string) => {
    const clinicId = clinicIds[position];
    if (!clinicId) throw new Error(`${shape.slug} has no clinic ${position} for ${whose}`);
    return clinicId;
  };

  const account = (kind: 'staff' | 'operator' | 'patient', login: string) => {
    const accountId = id('account', login);
    rows.account.push({
      id: accountId,
      clinicGroupId,
      kind,
      email: emailOf(login, shape),
      passwordHash,
      status: 'active',
    });
    return accountId;
  };

  for (const person of shape.staff) {
    const name = personName(randomFor(`staff/${person.login}`));
    const staffMemberId = id('staff', person.login);
    const treats = person.roles.some(({ role }) => role === 'physician');
    rows.staffMember.push({
      id: staffMemberId,
      clinicGroupId,
      accountId: account('staff', person.login),
      ...name,
      displayName: treats ? `Dr ${name.familyName}` : `${name.givenName} ${name.familyName}`,
    });
    for (const { clinic, role } of person.roles) {
      rows.staffAssignment.push({
        id: id('assignment', `${person.login}:${clinic}:${role}`),
        clinicGroupId,
        staffMemberId,
        clinicId: clinicAt(clinic, person.login),
        role,
        startsOn: STAFF_SINCE,
      });
    }
  }

  for (const login of shape.operators ?? []) account('operator', login);

  const recordNumbers = new Set<string>();
  for (let n = 0; n < shape.patients; n += 1) {
    const random = randomFor(`patient/${n}`);
    const patientId = id('patient', `${n}`);
    const name = personName(random);
    let recordNumber: string;
    do recordNumber = `P${String(random.int(0, 99_999_999)).padStart(8, '0')}`;
    while (recordNumbers.has(recordNumber));
    recordNumbers.add(recordNumber);
    const login = shape.portalLogins?.[n];
    const patient = {
      id: patientId,
      clinicGroupId,
      recordNumber,
      ...name,
      preferredName: random.chance(0.15) ? name.givenName.slice(0, 3) : null,
      // Whoever has a portal account of their own is an adult.
      dateOfBirth: birthDate(random, login ? 2005 : 2024),
      sex: random.pick(SEXES),
      language: random.pick(LANGUAGES),
      accountId: login ? account('patient', login) : null,
    };
    rows.patient.push(patient);

    // In turn, so every clinic has some. One in ten is also known at the next clinic.
    const home = n % clinicIds.length;
    const known = new Set([home, random.chance(0.1) ? (home + 1) % clinicIds.length : home]);
    for (const clinic of known) {
      rows.patientClinic.push({
        id: id('patient-clinic', `${n}:${clinic}`),
        clinicGroupId,
        patientId,
        clinicId: clinicAt(clinic, `patient ${n}`),
      });
    }

    // What registering a patient writes to the history: one entry per field group. The
    // history is read in ID order, so the second entry is stamped a millisecond later.
    const { preferredName, sex, language } = patient;
    const dateOfBirth = patient.dateOfBirth.toISOString().slice(0, 10);
    const first = { clinicGroupId, patientId, entityType: 'patient', entityId: patientId };
    rows.patientRecordVersion.push(
      {
        ...first,
        id: id('version', `${n}:identity`),
        fieldGroup: 'identity',
        after: { recordNumber, ...name, preferredName, dateOfBirth },
      },
      {
        ...first,
        id: id('version', `${n}:demographics`, 1),
        fieldGroup: 'demographics',
        after: { sex, language },
      },
    );
  }

  return rows;
}
