import { startApp, type TenantContext, type TestApp } from '../app';
import { asStaff, clinicGroup, type World } from './world';

const PROVIDERS = '/api/v1/providers';

describe('making a staff member a provider', () => {
  let t: TestApp;
  let w: World;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  const make = (staffMemberId: string, ctx = w.as.clinic_admin) =>
    as(ctx).post(PROVIDERS).send({ staffMemberId });

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await clinicGroup(t.make);
  });

  it('is done by a clinic admin, for a nurse or a physician at their clinic', async () => {
    const nurse = w.staff.nurse.staffMember;
    const created = await make(nurse.id);
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: expect.any(String),
      staffMemberId: nurse.id,
      displayName: nurse.displayName,
    });
    const list = await as(w.as.front_desk).get(`${PROVIDERS}?clinicId=${w.north.id}`).expect(200);
    expect(list.body.items).toContainEqual(created.body);

    const colleague = await t.make.staff(w.group, [{ clinic: w.north, role: 'physician' }]);
    await make(colleague.staffMember.id).expect(201);
  });

  it('is kept in the audit log, with who did it', async () => {
    const nurse = w.staff.nurse.staffMember;
    await make(nurse.id).expect(201);
    expect(
      await t.prisma.auditEvent.findMany({ where: { action: 'provider:manage' } }),
    ).toMatchObject([{ outcome: 'allowed', resourceType: 'staff-member', resourceId: nurse.id }]);

    // Nothing is kept of an attempt that made nobody a provider.
    await make(nurse.id).expect(409);
    await make(w.staff.front_desk.staffMember.id).expect(422);
    expect(await t.prisma.auditEvent.count({ where: { action: 'provider:manage' } })).toBe(1);
    expect(await t.prisma.provider.count()).toBe(2);
  });

  it('happens once for each person', async () => {
    const again = await make(w.staff.physician.staffMember.id);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('already-a-provider');
    expect(await t.prisma.provider.count()).toBe(1);
  });

  it('is not for someone without a clinical role at the admin’s clinic', async () => {
    const refused = async (staffMemberId: string) => {
      const response = await make(staffMemberId);
      expect(response.status).toBe(422);
      expect(response.body.code).toBe('not-a-clinician');
    };
    await refused(w.staff.front_desk.staffMember.id);
    await refused(w.staff.clinic_admin.staffMember.id);
    // A nurse at the south clinic, who only helps at the desk here.
    const both = await t.make.staff(w.group, [
      { clinic: w.south, role: 'nurse' },
      { clinic: w.north, role: 'front_desk' },
    ]);
    await refused(both.staffMember.id);
    expect(await t.prisma.provider.count()).toBe(1);
  });

  it('is refused for staff of a clinic the admin does not run', async () => {
    const elsewhere = await t.make.staff(w.group, [{ clinic: w.south, role: 'physician' }]);
    const response = await make(elsewhere.staffMember.id);
    expect(response.status).toBe(403);
    expect(await t.prisma.auditEvent.findMany({ where: { outcome: 'denied' } })).toMatchObject([
      {
        action: 'provider:manage',
        resourceType: 'staff-member',
        resourceId: elsewhere.staffMember.id,
        actorAccountId: w.staff.clinic_admin.account.id,
      },
    ]);

    const southAdmin = asStaff(w.staff.clinic_admin, { clinic: w.south, role: 'clinic_admin' });
    await make(elsewhere.staffMember.id, southAdmin).expect(201);
  });

  it('is refused once the role has ended, and for someone who has left', async () => {
    const former = await t.make.staff(w.group, [{ clinic: w.north, role: 'nurse' }]);
    await t.prisma.staffAssignment.updateMany({
      where: { staffMemberId: former.staffMember.id },
      data: { endsOn: new Date('2020-01-31') },
    });
    await make(former.staffMember.id).expect(403);

    const gone = await t.make.staff(w.group, [{ clinic: w.north, role: 'nurse' }]);
    await t.prisma.staffMember.update({
      where: { id: gone.staffMember.id },
      data: { status: 'left' },
    });
    const response = await make(gone.staffMember.id);
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('staff-member-not-found');
    await as(w.as.clinic_admin).post(PROVIDERS).send({}).expect(400);
  });

  it('cannot reach staff of another clinic group', async () => {
    const theirs = await clinicGroup(t.make);
    // Signed in to the other group, with a role claimed at this group's clinic.
    const intruder = asStaff(theirs.staff.clinic_admin, { clinic: w.north, role: 'clinic_admin' });
    const response = await make(w.staff.nurse.staffMember.id, intruder);
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('staff-member-not-found');
    expect(await t.prisma.provider.count()).toBe(2);
  });
});
