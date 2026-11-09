import type { Prisma } from '../src';
import { personName, phoneNumber, streetAddress } from './names';
import { stableId } from './ids';
import { createRandom, type Random } from './random';
import { PRICE_LIST, type GroupShape } from './shape';

/** Rows per table. The keys are in an order that satisfies the foreign keys. */
export interface Rows {
  clinicGroup: Prisma.ClinicGroupCreateManyInput[];
  payer: Prisma.PayerCreateManyInput[];
  clinic: Prisma.ClinicCreateManyInput[];
  account: Prisma.AccountCreateManyInput[];
  staffMember: Prisma.StaffMemberCreateManyInput[];
  staffAssignment: Prisma.StaffAssignmentCreateManyInput[];
  patient: Prisma.PatientCreateManyInput[];
  patientClinic: Prisma.PatientClinicCreateManyInput[];
  patientContact: Prisma.PatientContactCreateManyInput[];
  insurancePolicy: Prisma.InsurancePolicyCreateManyInput[];
  patientRecordVersion: Prisma.PatientRecordVersionCreateManyInput[];
  serviceCode: Prisma.ServiceCodeCreateManyInput[];
}

export const emptyRows = (): Rows => ({
  clinicGroup: [],
  payer: [],
  clinic: [],
  account: [],
  staffMember: [],
  staffAssignment: [],
  patient: [],
  patientClinic: [],
  patientContact: [],
  insurancePolicy: [],
  patientRecordVersion: [],
  serviceCode: [],
});

const STAFF_SINCE = new Date('2026-01-01');
const LANGUAGES = ['en', 'en', 'en', 'en', 'es', 'es-MX', 'fr', 'pl', 'vi', 'zh'] as const;
const SEXES = ['female', 'female', 'female', 'male', 'male', 'male', 'other', 'unknown'] as const;

/** A day from 1936 on, at midnight UTC, which is how Prisma writes a `date` column. */
const birthDate = (random: Random, latestYear: number) =>
  new Date(Date.UTC(random.int(1936, latestYear), random.int(0, 11), random.int(1, 28)));

type ContactKind = 'phone' | 'email' | 'address' | 'emergency';
type ContactFields = Partial<
  Record<
    | 'name'
    | 'relationship'
    | 'phone'
    | 'email'
    | 'line1'
    | 'line2'
    | 'city'
    | 'region'
    | 'postalCode',
    string | null
  >
>;
/**
 * Where each later entry sits in a patient's history, after the two that registering writes
 * (0 and 1). The number becomes part of the entry's ID, so it is fixed for each key and never
 * counted: an entry keeps its ID whatever else the patient has. A new key takes the next
 * free number, and none is ever reused.
 */
const HISTORY_TICK = {
  'contact:phone': 2,
  'contact:email': 3,
  'contact:address': 4,
  'contact:emergency': 5,
  'policy:earlier': 6,
  'policy:primary': 7,
  'policy:secondary': 8,
} as const;

const RELATIONSHIPS = ['spouse', 'parent', 'child', 'sibling', 'friend', 'neighbour'] as const;
const localDate = (date: Date) => date.toISOString().slice(0, 10);
/** The first day of a month, at midnight UTC. Cover starts and ends with a month. */
const monthStart = (year: number, month: number) => new Date(Date.UTC(year, month, 1));
const dayBefore = (date: Date) => new Date(date.getTime() - 86_400_000);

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

  const payerIds = (shape.payers ?? []).map(({ code, name }) => {
    const payerId = id('payer', code);
    rows.payer.push({ id: payerId, clinicGroupId, code, name });
    return payerId;
  });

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
    const dateOfBirth = localDate(patient.dateOfBirth);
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

    // Later entries of the history. An edit through the API writes the same entry: the
    // fields of the new row, under its field group.
    const record = (
      fieldGroup: 'contact' | 'insurance',
      entityId: string,
      key: keyof typeof HISTORY_TICK,
      after: Partial<Record<string, string | null>>,
    ) => {
      rows.patientRecordVersion.push({
        id: id('version', `${n}:${key}`, HISTORY_TICK[key]),
        clinicGroupId,
        patientId,
        entityType: fieldGroup === 'contact' ? 'patient-contact' : 'insurance-policy',
        entityId,
        fieldGroup,
        after,
      });
    };

    // Contacts and insurance draw from generators of their own, one per row, so the values
    // above stay as they were before these tables existed.
    const homeClinic = shape.clinics[home];
    const reach = randomFor(`patient/${n}/contacts`);
    // Two in ten cannot be reached at all. Whoever has a portal account has a phone number
    // and an address for messages, so that the portal has something to show.
    const reachable = Boolean(login) || reach.chance(0.8);
    const wanted: Record<ContactKind, boolean> = {
      phone: Boolean(login) || reach.fork('phone').chance(0.85),
      email: Boolean(login) || reach.fork('email').chance(0.5),
      address: reach.fork('address').chance(0.6),
      emergency: reach.fork('emergency').chance(0.35),
    };
    // Reachable means by one way at least, and that way is the phone.
    if (!Object.values(wanted).includes(true)) wanted.phone = true;
    const addContact = (kind: ContactKind, fields: ContactFields) => {
      const contactId = id('contact', `${n}:${kind}`);
      rows.patientContact.push({ id: contactId, clinicGroupId, patientId, kind, ...fields });
      record('contact', contactId, `contact:${kind}`, fields);
    };
    if (homeClinic && reachable) {
      const { areaCode, city, region, postalCode } = homeClinic;
      if (wanted.phone) {
        addContact('phone', { phone: phoneNumber(reach.fork('phone/values'), areaCode) });
      }
      if (wanted.email) {
        // The account's own address for a portal holder, and one as reserved for the others.
        const given = name.givenName.toLowerCase().replace(/[^a-z]/g, '');
        addContact('email', {
          email: login ? emailOf(login, shape) : `${given}.${n}@mail.example.com`,
        });
      }
      if (wanted.address) {
        const random = reach.fork('address/values');
        addContact('address', {
          line1: streetAddress(random),
          line2: random.chance(0.25) ? `Apt ${random.int(1, 40)}` : null,
          city,
          region,
          postalCode,
        });
      }
      if (wanted.emergency) {
        const random = reach.fork('emergency/values');
        const person = personName(random);
        addContact('emergency', {
          name: `${person.givenName} ${person.familyName}`,
          relationship: random.chance(0.8) ? random.pick(RELATIONSHIPS) : null,
          phone: phoneNumber(random, areaCode),
        });
      }
    }

    // Two in ten have no insurance, six have one policy and two have two: either a
    // secondary one, or a policy that ended the day before the current one began. Whoever
    // has a portal account has one policy at least.
    const cover = randomFor(`patient/${n}/insurance`);
    const drawn = cover.int(0, 9);
    let policies = 2;
    if (drawn < 8) policies = 1;
    if (drawn < 2 && !login) policies = 0;
    if (payerIds.length === 0) policies = 0;
    const addPolicy = (
      key: 'primary' | 'secondary' | 'earlier',
      validFrom: Date,
      validTo: Date | null,
    ) => {
      const random = cover.fork(key);
      const policyId = id('policy', `${n}:${key}`);
      const fields = {
        payerId: random.pick(payerIds),
        memberNumber: `M${random.int(10_000_000, 99_999_999)}`,
        groupNumber: random.chance(0.5) ? `G${random.int(1000, 9999)}` : null,
        priority: key === 'secondary' ? ('secondary' as const) : ('primary' as const),
      };
      rows.insurancePolicy.push({
        id: policyId,
        clinicGroupId,
        patientId,
        ...fields,
        validFrom,
        validTo,
      });
      record('insurance', policyId, `policy:${key}`, {
        ...fields,
        validFrom: localDate(validFrom),
        validTo: validTo && localDate(validTo),
      });
    };
    if (policies > 0) {
      const since = monthStart(cover.int(2023, 2025), cover.int(0, 11));
      const changedInsurer = policies === 2 && cover.chance(0.5);
      if (changedInsurer) {
        addPolicy('earlier', monthStart(2021, cover.int(0, 11)), dayBefore(since));
      }
      addPolicy('primary', since, null);
      if (policies === 2 && !changedInsurer) {
        addPolicy('secondary', monthStart(cover.int(2024, 2026), cover.int(0, 8)), null);
      }
    }
  }

  // Every group that sees patients bills from the same list. A group may change its prices
  // afterwards, and the seed leaves a row that exists alone.
  if (shape.clinics.length > 0) {
    for (const { code, description, unitPriceCents } of PRICE_LIST) {
      rows.serviceCode.push({
        id: id('service-code', code),
        clinicGroupId,
        code,
        description,
        unitPriceCents,
      });
    }
  }

  return rows;
}
