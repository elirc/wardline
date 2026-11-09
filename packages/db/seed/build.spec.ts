import { buildGroup, type Rows } from './build';
import { createRandom } from './random';
import { buildAll } from './seed';
import { SMALL } from './shape';

const build = (seed = SMALL.seed) => [...buildAll({ ...SMALL, seed }, 'a-hash')];
const all = build();
const every = <K extends keyof (typeof all)[number]>(table: K) =>
  all.flatMap((rows) => rows[table] as (typeof all)[number][K][number][]);

describe('the small seed', () => {
  it('builds the same rows every time, IDs included', () => {
    expect(build()).toEqual(all);
  });

  it('gives each row the ID of its name', () => {
    // Written out, because comparing the builder with itself cannot show that an ID moved. If
    // one of these changes, databases that are already seeded no longer match the seed.
    expect(all[0]?.clinicGroup[0]?.id).toBe('019b76da-a800-730d-a828-bced1f0892a8');
    expect(all[0]?.clinic[1]?.id).toBe('019b76da-a800-77e6-b263-e3276744d11a');
    expect(
      all[0]?.account.find(({ email }) => email === 'front-desk@north-shore.example.com')?.id,
    ).toBe('019b76da-a800-7791-bc9b-335d7c8d936a');
    expect(all[1]?.patient[9]?.id).toBe('019b76da-a800-74eb-ae55-93951a9e7207');
    expect(all[0]?.patientRecordVersion[1]?.id).toBe('019b76da-a801-7090-8668-a49133745e12');
  });

  it('keeps every ID when a builder draws one more value for each row', () => {
    const ids = (rows: Rows) =>
      Object.fromEntries(
        Object.entries(rows).map(([table, list]) => [
          table,
          (list as Record<string, unknown>[]).map((row) =>
            Object.fromEntries(Object.entries(row).filter(([column]) => /^id$|Id$/.test(column))),
          ),
        ]),
      );
    const [north] = SMALL.groups;
    if (!north) throw new Error('The small seed has no groups');
    // What a new column does: every row's generator has given out one value already.
    const changed = buildGroup(north, SMALL.seed, 'a-hash', (key) => {
      const random = createRandom(`${SMALL.seed}/${north.slug}/${key}`);
      random.int(0, 9);
      return random;
    });

    expect(changed.staffMember).not.toEqual(all[0]?.staffMember);
    expect(changed.patient.map((patient) => patient.recordNumber)).not.toEqual(
      all[0]?.patient.map((patient) => patient.recordNumber),
    );
    // Whether a patient is also known at a second clinic, can be reached or is insured is
    // drawn, so those rows and their history entries come and go.
    const settled = ({
      patientClinic: _clinics,
      patientContact: _contacts,
      insurancePolicy: _policies,
      patientRecordVersion: versions,
      ...rest
    }: ReturnType<typeof ids>) => ({
      ...rest,
      registered: versions?.filter((version) => version.entityId === version.patientId),
    });
    expect(settled(ids(changed))).toEqual(settled(ids(all[0] as Rows)));
  });

  it('keeps the ID of a history entry whatever else the patient has', () => {
    const [north] = SMALL.groups;
    if (!north) throw new Error('The small seed has no groups');
    // Other chances for every row: patients gain and lose contacts and policies.
    const changed = buildGroup(north, SMALL.seed, 'a-hash', (key) => {
      const random = createRandom(`${SMALL.seed}/${north.slug}/${key}`);
      random.int(0, 9);
      return random;
    });
    const entryOf = (rows: Rows) =>
      new Map(rows.patientRecordVersion.map((version) => [version.entityId, version.id]));
    const before = entryOf(all[0] as Rows);
    const after = entryOf(changed);
    const inBoth = [...before.keys()].filter((entityId) => after.has(entityId));
    const contacts = (rows: Rows) => rows.patientContact.map((contact) => contact.id).join();

    // The patients do have other contacts now, and some rows are in both builds.
    expect(contacts(changed)).not.toBe(contacts(all[0] as Rows));
    expect(inBoth.length).toBeGreaterThan(north.patients);
    for (const entityId of inBoth) expect(after.get(entityId)).toBe(before.get(entityId));

    // Written out, for the same reason as the IDs above: the first patient's phone number.
    const phone = all[0]?.patientContact.find((contact) => contact.kind === 'phone');
    expect(phone?.patientId).toBe(all[0]?.patient[0]?.id);
    expect(before.get(phone?.id ?? '')).toMatch(/^019b76da-a802-7/);
  });

  it('makes everyone with a portal account an adult', () => {
    for (const patient of every('patient').filter(({ accountId }) => accountId)) {
      expect(new Date(patient.dateOfBirth).getUTCFullYear()).toBeLessThanOrEqual(2005);
    }
  });

  it('builds other people from another seed', () => {
    const other = build('something-else');

    expect(other[0]?.clinicGroup[0]?.id).not.toBe(all[0]?.clinicGroup[0]?.id);
    expect(other[0]?.clinicGroup[0]?.slug).toBe(all[0]?.clinicGroup[0]?.slug);
  });

  it('has two clinic groups, and three clinics in three time zones', () => {
    expect(every('clinicGroup').map((group) => group.slug)).toEqual([
      'north-shore',
      'cedar-valley',
      'wardline-operations',
    ]);
    expect(new Set(every('clinic').map((clinic) => clinic.timeZone)).size).toBe(3);
  });

  it('keeps the one system admin in the operations group, which has no clinics', () => {
    const operators = every('account').filter((account) => account.kind === 'operator');

    expect(operators.map((account) => account.email)).toEqual([
      'system-admin@wardline-operations.example.com',
    ]);
    expect(operators[0]?.clinicGroupId).toBe(all[2]?.clinicGroup[0]?.id);
    expect(all[2]?.clinic).toEqual([]);
  });

  it('has 30 patients, some at every clinic, and one portal account per clinic group', () => {
    expect(all.map((rows) => rows.patient.length)).toEqual([20, 10, 0]);
    for (const clinic of every('clinic')) {
      const here = every('patientClinic').filter((row) => row.clinicId === clinic.id);
      expect(here.length).toBeGreaterThanOrEqual(5);
    }

    const portal = every('account').filter((account) => account.kind === 'patient');
    expect(portal.map((account) => account.email)).toEqual([
      'patient@north-shore.example.com',
      'patient@cedar-valley.example.com',
    ]);
    const holders = every('patient').filter((patient) => patient.accountId);
    expect(holders.map((patient) => patient.accountId)).toEqual(portal.map(({ id }) => id));
  });

  it('writes the first history entries of every patient', () => {
    const versions = every('patientRecordVersion').filter(
      (version) => version.entityType === 'patient',
    );

    expect(versions).toHaveLength(60);
    for (const patient of every('patient')) {
      const groups = versions.filter((version) => version.patientId === patient.id);
      expect(groups.map((version) => version.fieldGroup)).toEqual(['identity', 'demographics']);
      expect(groups[0]?.after).toMatchObject({
        recordNumber: patient.recordNumber,
        dateOfBirth: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      });
    }
  });

  it('gives each clinic group somebody in every staff role', () => {
    for (const rows of all.slice(0, 2)) {
      const roles = new Set(rows.staffAssignment.map((assignment) => assignment.role));

      expect([...roles].sort()).toEqual([
        'billing',
        'clinic_admin',
        'front_desk',
        'nurse',
        'physician',
      ]);
    }
  });

  it('gives each group with clinics the same price list, in whole cents', () => {
    expect(all.map((rows) => rows.serviceCode.length)).toEqual([10, 10, 0]);
    for (const { code, unitPriceCents } of every('serviceCode')) {
      // What a visit may send as a service code (packages/contracts).
      expect(code).toMatch(/^[A-Z0-9][A-Z0-9.-]{0,19}$/);
      expect(Number.isInteger(unitPriceCents) && unitPriceCents > 0).toBe(true);
    }
    expect(all[0]?.serviceCode.map(({ code }) => code)).toEqual(
      all[1]?.serviceCode.map(({ code }) => code),
    );
  });

  it('keeps every row inside its own group', () => {
    for (const rows of all) {
      const groupId = rows.clinicGroup[0]?.id;
      const owned = [
        rows.clinic,
        rows.account,
        rows.staffMember,
        rows.staffAssignment,
        rows.patient,
        rows.patientClinic,
        rows.patientContact,
        rows.payer,
        rows.insurancePolicy,
        rows.patientRecordVersion,
        rows.serviceCode,
      ].flat();

      expect(owned.every((row) => row.clinicGroupId === groupId)).toBe(true);
    }
  });

  it('never repeats an ID or an address', () => {
    const ids = [
      ...every('clinic'),
      ...every('account'),
      ...every('staffMember'),
      ...every('patient'),
      ...every('patientContact'),
      ...every('payer'),
      ...every('insurancePolicy'),
      ...every('patientRecordVersion'),
      ...every('serviceCode'),
    ].map((row) => row.id);
    const numbers = every('patient').map((patient) => patient.recordNumber);
    const emails = every('account').map((account) => account.email);

    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(emails).size).toBe(emails.length);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it('uses only addresses and numbers that are reserved for examples', () => {
    for (const { email } of every('account'))
      expect(email).toMatch(/^[a-z.-]+@[a-z-]+\.example\.com$/);
    for (const { phone } of every('clinic')) expect(phone).toMatch(/^\+1\d{3}55501\d{2}$/);
    for (const { phone, email } of every('patientContact')) {
      if (phone) expect(phone).toMatch(/^\+1\d{3}55501\d{2}$/);
      if (email) expect(email).toMatch(/^[a-z.0-9-]+@[a-z.-]+\.example\.com$/);
    }
  });

  it('gives each clinic group four or five payers of its own', () => {
    expect(all.map((rows) => rows.payer.length)).toEqual([5, 4, 0]);
    const codes = every('payer').map((payer) => payer.code);
    expect(new Set(codes).size).toBe(9);
  });

  it('lets most patients be reached, with one contact of a kind at most', () => {
    const contacts = every('patientContact');
    const reached = new Set(contacts.map((contact) => contact.patientId));
    const perKind = contacts.map((contact) => `${contact.patientId} ${contact.kind}`);

    expect(reached.size).toBeGreaterThan(15);
    expect(reached.size).toBeLessThan(30);
    expect(new Set(perKind).size).toBe(perKind.length);
    for (const kind of ['phone', 'email', 'address', 'emergency']) {
      expect(contacts.some((contact) => contact.kind === kind)).toBe(true);
    }
    for (const contact of contacts.filter(({ kind }) => kind === 'address')) {
      expect(contact).toMatchObject({
        line1: expect.any(String),
        city: expect.any(String),
        region: expect.any(String),
        postalCode: expect.any(String),
      });
    }
  });

  it('insures most patients with one or two policies, and leaves a few without', () => {
    const policies = every('insurancePolicy');
    const perPatient = every('patient').map(
      (patient) => policies.filter((policy) => policy.patientId === patient.id).length,
    );

    expect(Math.max(...perPatient)).toBe(2);
    expect(perPatient.filter((count) => count === 0).length).toBeGreaterThanOrEqual(1);
    expect(perPatient.filter((count) => count === 0).length).toBeLessThan(15);
    for (const rows of all) {
      const payers = new Set(rows.payer.map((payer) => payer.id));
      expect(rows.insurancePolicy.every((policy) => payers.has(policy.payerId))).toBe(true);
    }
  });

  it('never lets two policies of one priority cover the same day', () => {
    const policies = every('insurancePolicy');
    const end = (policy: (typeof policies)[number]) =>
      policy.validTo ? new Date(policy.validTo).getTime() : Infinity;
    const start = (policy: (typeof policies)[number]) => new Date(policy.validFrom).getTime();

    for (const policy of policies) {
      expect(end(policy)).toBeGreaterThanOrEqual(start(policy));
      const clashing = policies.filter(
        (other) =>
          other.id !== policy.id &&
          other.patientId === policy.patientId &&
          other.priority === policy.priority &&
          start(other) <= end(policy) &&
          start(policy) <= end(other),
      );
      expect(clashing).toEqual([]);
    }
  });

  it('gives whoever has a portal account a phone number, an address for messages and a policy', () => {
    for (const patient of every('patient').filter(({ accountId }) => accountId)) {
      const kinds = every('patientContact')
        .filter((contact) => contact.patientId === patient.id)
        .map((contact) => contact.kind);
      expect(kinds).toEqual(expect.arrayContaining(['phone', 'email']));
      expect(every('insurancePolicy').some((policy) => policy.patientId === patient.id)).toBe(true);
    }
  });

  it('writes a history entry for every contact and policy, after the first two', () => {
    const versions = every('patientRecordVersion');
    for (const row of [...every('patientContact'), ...every('insurancePolicy')]) {
      const entries = versions.filter((version) => version.entityId === row.id);
      const registered = versions.find((version) => version.entityId === row.patientId);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        patientId: row.patientId,
        fieldGroup: 'kind' in row ? 'contact' : 'insurance',
        entityType: 'kind' in row ? 'patient-contact' : 'insurance-policy',
      });
      // History is read in ID order.
      expect((entries[0]?.id ?? '') > (registered?.id ?? '')).toBe(true);
    }
    const dated = versions.find((version) => version.fieldGroup === 'insurance');
    expect(dated?.after).toMatchObject({ validFrom: expect.stringMatching(/^\d{4}-\d\d-01$/) });
  });
});
