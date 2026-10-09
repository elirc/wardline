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
    // Whether a patient is also known at a second clinic is drawn, so those rows come and go.
    const { patientClinic: _drawn, ...kept } = ids(changed);
    const { patientClinic: _before, ...before } = ids(all[0] as Rows);
    expect(kept).toEqual(before);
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
    const versions = every('patientRecordVersion');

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
        rows.patientRecordVersion,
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
      ...every('patientRecordVersion'),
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
  });
});
