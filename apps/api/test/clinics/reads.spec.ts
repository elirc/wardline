import { addDays, localDateAt } from '@wardline/time';
import { ClinicsService, StaffService } from '../../src/modules/clinics';
import { systemContext } from '../../src/platform/context';
import { Database } from '../../src/platform/database';
import { startApp, type TestApp } from '../app';

// What other modules ask Clinics, since they may not read its tables themselves.
describe('what Clinics tells other modules', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.stop());
  beforeEach(() => t.reset());

  const world = async () => {
    const [ours, theirs] = [await t.make.group(), await t.make.group()];
    const north = await t.make.clinic(ours, { timeZone: 'America/Chicago' });
    const far = await t.make.clinic(ours, { timeZone: 'Pacific/Auckland' });
    const foreign = await t.make.clinic(theirs, { timeZone: 'Europe/Lisbon' });
    const ctx = systemContext(ours.id, 'test');
    return { ours, theirs, north, far, foreign, ctx, db: t.app.get(Database).for(ctx) };
  };
  const day = (date: string) => new Date(`${date}T00:00:00Z`);

  it('gives the zones of the clinics that are asked for, in the caller’s group only', async () => {
    const { north, far, foreign, ctx, db } = await world();
    const zones = await t.app.get(ClinicsService).zonesOf(ctx, db, [far.id, foreign.id, north.id]);
    expect(zones).toHaveLength(2);
    expect(zones).toEqual(
      expect.arrayContaining([
        { id: north.id, timeZone: 'America/Chicago' },
        { id: far.id, timeZone: 'Pacific/Auckland' },
      ]),
    );
    expect(await t.app.get(ClinicsService).zonesOf(ctx, db, [])).toEqual([]);
  });

  it('gives display names by staff member, also of people who left', async () => {
    const { ours, theirs, north, foreign, ctx, db } = await world();
    const here = await t.make.staff(ours, [{ clinic: north, role: 'nurse' }], {
      displayName: 'Nurse Okoro',
    });
    const left = await t.make.staff(ours, [{ clinic: north, role: 'nurse' }], {
      displayName: 'Nurse Before',
    });
    await t.prisma.staffMember.update({
      where: { id: left.staffMember.id },
      data: { status: 'left' },
    });
    const stranger = await t.make.staff(theirs, [{ clinic: foreign, role: 'nurse' }]);

    const ids = [here, left, stranger].map((person) => person.staffMember.id);
    const names = await t.app.get(StaffService).namesOf(ctx, db, ids);
    expect([...names]).toEqual(
      expect.arrayContaining([
        [here.staffMember.id, 'Nurse Okoro'],
        [left.staffMember.id, 'Nurse Before'],
      ]),
    );
    expect(names.size).toBe(2);
  });

  it('gives display names by account in one query, also of people who left', async () => {
    const { ours, theirs, north, foreign, ctx } = await world();
    const here = await t.make.staff(ours, [{ clinic: north, role: 'nurse' }], {
      displayName: 'Nurse Okoro',
    });
    const left = await t.make.staff(ours, [], { displayName: 'Nurse Before' });
    await t.prisma.staffMember.update({
      where: { id: left.staffMember.id },
      data: { status: 'left' },
    });
    const stranger = await t.make.staff(theirs, [{ clinic: foreign, role: 'nurse' }]);
    const portal = await t.prisma.account.create({
      data: { clinicGroupId: ours.id, kind: 'patient', status: 'active', email: 'p@example.com' },
    });

    const staff = t.app.get(StaffService);
    const ids = [here, left, stranger].map((person) => person.account.id);
    // A client that sees every group, as a job may hold, still answers for the caller's group.
    for (const db of [t.app.get(Database).for(ctx), t.app.get(Database).unscoped]) {
      const names = await staff.namesByAccount(ctx, db, [...ids, ...ids, portal.id]);
      expect([...names]).toEqual(
        expect.arrayContaining([
          [here.account.id, 'Nurse Okoro'],
          [left.account.id, 'Nurse Before'],
        ]),
      );
      expect(names.size).toBe(2);
    }

    // A stand-in client that counts what it is asked.
    const asked: unknown[] = [];
    const counting = {
      staffMember: {
        findMany: async (args: unknown) => {
          asked.push(args);
          return [];
        },
      },
    };
    await staff.namesByAccount(ctx, counting as never, ids);
    await staff.namesByAccount(ctx, counting as never, []);
    expect(asked).toHaveLength(1);
  });

  it('gives every role held at a clinic with its dates, without people who left', async () => {
    const { ours, north, far, ctx, db } = await world();
    const staff = t.app.get(StaffService);
    const nurse = await t.make.staff(ours, [
      { clinic: north, role: 'nurse' },
      { clinic: far, role: 'front_desk' },
    ]);
    await t.prisma.staffAssignment.updateMany({
      where: { staffMemberId: nurse.staffMember.id, clinicId: north.id },
      data: { endsOn: day('2026-03-31') },
    });
    await t.prisma.staffAssignment.create({
      data: {
        clinicGroupId: ours.id,
        staffMemberId: nurse.staffMember.id,
        clinicId: north.id,
        role: 'clinic_admin',
        startsOn: day('2026-04-01'),
      },
    });
    const other = await t.make.staff(ours, [{ clinic: north, role: 'physician' }]);
    const gone = await t.make.staff(ours, [{ clinic: north, role: 'physician' }]);
    await t.prisma.staffMember.update({
      where: { id: gone.staffMember.id },
      data: { status: 'left' },
    });

    const all = await staff.rolesAt(ctx, db, north.id);
    expect([...all.keys()].sort()).toEqual([nurse.staffMember.id, other.staffMember.id].sort());
    expect(all.get(nurse.staffMember.id)).toEqual([
      { clinicId: north.id, role: 'nurse', startsOn: '2026-01-01', endsOn: '2026-03-31' },
      { clinicId: north.id, role: 'clinic_admin', startsOn: '2026-04-01', endsOn: null },
    ]);
    const one = await staff.rolesAt(ctx, db, north.id, [other.staffMember.id]);
    expect([...one]).toEqual([
      [
        other.staffMember.id,
        [{ clinicId: north.id, role: 'physician', startsOn: '2026-01-01', endsOn: null }],
      ],
    ]);
  });

  it('gives a person’s roles that have not ended, each by its own clinic’s calendar', async () => {
    const { ours, north, far, ctx, db } = await world();
    const staff = t.app.get(StaffService);
    const person = await t.make.staff(
      ours,
      [
        { clinic: north, role: 'nurse' },
        { clinic: north, role: 'front_desk' },
        { clinic: far, role: 'nurse' },
      ],
      { displayName: 'Nurse Adeyemi' },
    );
    const { id } = person.staffMember;
    const now = new Date();
    // Ends today at the far clinic, so it still counts there. Ended yesterday at the desk.
    const lastDayFar = localDateAt(now, 'Pacific/Auckland');
    await t.prisma.staffAssignment.updateMany({
      where: { staffMemberId: id, clinicId: far.id },
      data: { endsOn: day(lastDayFar) },
    });
    await t.prisma.staffAssignment.updateMany({
      where: { staffMemberId: id, clinicId: north.id, role: 'front_desk' },
      data: { endsOn: day(addDays(localDateAt(now, 'America/Chicago'), -1)) },
    });

    const found = await staff.openRolesOf(ctx, db, id);
    expect(found?.displayName).toBe('Nurse Adeyemi');
    expect(found?.roles).toHaveLength(2);
    expect(found?.roles).toEqual(
      expect.arrayContaining([
        { clinicId: north.id, role: 'nurse', startsOn: '2026-01-01', endsOn: null },
        { clinicId: far.id, role: 'nurse', startsOn: '2026-01-01', endsOn: lastDayFar },
      ]),
    );

    await t.prisma.staffMember.update({ where: { id }, data: { status: 'left' } });
    expect(await staff.openRolesOf(ctx, db, id)).toBeNull();
    expect(await staff.openRolesOf(ctx, db, '0197a5b0-0000-7000-8000-00000000000a')).toBeNull();
  });
});
