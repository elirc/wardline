import type { StaffRole } from '@wardline/db';
import { StaffService } from '../../src/modules/clinics';
import { startApp, type TenantContext, type TestApp } from '../app';
import { makeWorld, type World } from './world';

describe('who made a change, in the history of a record', () => {
  let t: TestApp;
  let w: World;
  let caller: TenantContext | null = null;
  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await makeWorld(t);
    caller = null;
  });
  afterEach(() => jest.restoreAllMocks());

  /** Somebody with a staff record, unlike the people of the shared world. */
  const employ = async (role: StaffRole, clinic: { id: string }, displayName: string) => {
    const { account, staffMember } = await t.make.staff(w.group, [{ clinic, role }], {
      displayName,
    });
    const ctx: TenantContext = {
      clinicGroupId: w.group.id,
      actor: {
        kind: 'staff',
        accountId: account.id,
        staffMemberId: staffMember.id,
        displayName,
        clinicRoles: [{ clinicId: clinic.id, role }],
      },
    };
    return { ctx, account, staffMember };
  };
  const rename = (patient: { id: string }, version: number, familyName: string) =>
    t.http().patch(`/api/v1/patients/${patient.id}/identity`).send({ version, familyName });
  const history = (patient: { id: string }, query = '') =>
    t.http().get(`/api/v1/patients/${patient.id}/history${query}`);
  const authors = (body: { items: { author: unknown }[] }) => body.items.map((item) => item.author);

  it('names a member of staff, also after they have left', async () => {
    const hale = await employ('front_desk', w.north, 'Morgan Hale');
    caller = hale.ctx;
    await rename(w.lovelace, 1, 'King').expect(200);
    await t.prisma.staffMember.update({
      where: { id: hale.staffMember.id },
      data: { status: 'left' },
    });
    await t.prisma.staffAssignment.deleteMany({ where: { staffMemberId: hale.staffMember.id } });

    // The staff list of the clinic no longer has the person. The record still says who it was.
    caller = w.staff('nurse');
    const staff = await t.http().get('/api/v1/staff').expect(200);
    expect(staff.text).not.toContain('Morgan Hale');
    const { body } = await history(w.lovelace).expect(200);
    expect(body.items).toMatchObject([
      { changedBy: hale.account.id, author: { kind: 'staff', name: 'Morgan Hale' } },
    ]);
  });

  it('names somebody at another clinic of the patient', async () => {
    const south = await employ('front_desk', w.south, 'Dana South');
    caller = south.ctx;
    await rename(w.both, 1, 'Queen').expect(200);

    caller = (await employ('physician', w.north, 'Dr North')).ctx;
    const { body } = await history(w.both).expect(200);
    expect(authors(body)).toEqual([{ kind: 'staff', name: 'Dana South' }]);
  });

  it('tells the patient and the system apart from the staff, and gives neither a name', async () => {
    const account = await t.prisma.account.create({
      data: {
        clinicGroupId: w.group.id,
        kind: 'patient',
        status: 'active',
        email: 'ada@example.com',
      },
    });
    await t.prisma.patient.update({
      where: { id: w.lovelace.id },
      data: { accountId: account.id },
    });
    caller = {
      clinicGroupId: w.group.id,
      actor: { kind: 'patient', accountId: account.id, patientId: w.lovelace.id },
    };
    await t
      .http()
      .put(`/api/v1/patients/${w.lovelace.id}/contacts/phone`)
      .send({ version: 1, phone: '555-0100' })
      .expect(200);
    const row = {
      clinicGroupId: w.group.id,
      patientId: w.lovelace.id,
      entityType: 'patient',
      entityId: w.lovelace.id,
      fieldGroup: 'identity',
    };
    // A job has no account.
    await t.prisma.patientRecordVersion.create({ data: { ...row, after: { givenName: 'Ada' } } });

    caller = (await employ('front_desk', w.north, 'Morgan Hale')).ctx;
    const { body } = await history(w.lovelace).expect(200);
    expect(body.items).toMatchObject([
      { changedBy: null, author: { kind: 'system' } },
      { changedBy: account.id, author: { kind: 'patient' } },
    ]);
    expect(authors(body)).toEqual([{ kind: 'system' }, { kind: 'patient' }]);
  });

  it('never names the staff of another clinic group, or an account that is not staff', async () => {
    const theirs = await t.make.staff(w.otherGroup, [], { displayName: 'Somebody Else' });
    const row = {
      clinicGroupId: w.group.id,
      patientId: w.lovelace.id,
      entityType: 'patient',
      entityId: w.lovelace.id,
      fieldGroup: 'identity',
      after: { givenName: 'Ada' },
    };
    await t.prisma.patientRecordVersion.create({
      data: { ...row, changedBy: theirs.account.id },
    });
    // The front desk of the shared world has an account ID and no staff record.
    caller = w.staff('front_desk');
    await rename(w.lovelace, 1, 'King').expect(200);

    const { body, text } = await history(w.lovelace).expect(200);
    expect(authors(body)).toEqual([{ kind: 'unknown' }, { kind: 'unknown' }]);
    expect(text).not.toContain('Somebody Else');
  });

  it('asks Clinics for the names once for a page, not once for each entry', async () => {
    const hale = await employ('front_desk', w.north, 'Morgan Hale');
    const reyes = await employ('front_desk', w.north, 'Sam Reyes');
    const names = ['King', 'Queen', 'Prince', 'Duke', 'Earl'];
    for (const [index, familyName] of names.entries()) {
      caller = index % 2 === 0 ? hale.ctx : reyes.ctx;
      await rename(w.lovelace, index + 1, familyName).expect(200);
    }
    const asked = jest.spyOn(t.app.get(StaffService), 'namesByAccount');

    const { body } = await history(w.lovelace).expect(200);
    expect(authors(body)).toEqual([
      { kind: 'staff', name: 'Morgan Hale' },
      { kind: 'staff', name: 'Sam Reyes' },
      { kind: 'staff', name: 'Morgan Hale' },
      { kind: 'staff', name: 'Sam Reyes' },
      { kind: 'staff', name: 'Morgan Hale' },
    ]);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.calls[0]?.[2]).toHaveLength(5);

    // Each page asks once more, and only for the accounts on it.
    await history(w.lovelace, '?limit=2').expect(200);
    expect(asked).toHaveBeenCalledTimes(2);
    expect(new Set(asked.mock.calls[1]?.[2])).toEqual(new Set([hale.account.id, reyes.account.id]));
  });
});
