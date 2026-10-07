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
      const owned = [rows.clinic, rows.account, rows.staffMember, rows.staffAssignment].flat();

      expect(owned.every((row) => row.clinicGroupId === groupId)).toBe(true);
    }
  });

  it('never repeats an ID or an address', () => {
    const ids = [...every('clinic'), ...every('account'), ...every('staffMember')].map(
      (row) => row.id,
    );
    const emails = every('account').map((account) => account.email);

    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(emails).size).toBe(emails.length);
  });

  it('uses only addresses and numbers that are reserved for examples', () => {
    for (const { email } of every('account'))
      expect(email).toMatch(/^[a-z.-]+@[a-z-]+\.example\.com$/);
    for (const { phone } of every('clinic')) expect(phone).toMatch(/^\+1\d{3}55501\d{2}$/);
  });
});
