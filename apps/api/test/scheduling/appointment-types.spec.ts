import { startApp, type TenantContext, type TestApp } from '../app';
import { clinicGroup, type World } from './world';

const TYPES = '/api/v1/appointment-types';

describe('appointment types', () => {
  let t: TestApp;
  let w: World;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await clinicGroup(t.make);
  });

  it('are created by a clinic admin and listed by name', async () => {
    const created = await as(w.as.clinic_admin)
      .post(TYPES)
      .send({ name: '  Vaccination ', minutes: 10, patientBookable: true });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: expect.any(String),
      name: 'Vaccination',
      minutes: 10,
      patientBookable: true,
      version: 1,
    });
    await as(w.as.clinic_admin).post(TYPES).send({ name: 'Annual check', minutes: 40 }).expect(201);

    const list = await as(w.as.front_desk).get(TYPES).expect(200);
    expect(list.body.items).toMatchObject([
      { name: 'Annual check', minutes: 40, patientBookable: false },
      { name: 'Vaccination' },
    ]);
  });

  it('show patients only what they can book themselves', async () => {
    await t.make.appointmentType(w.group, { name: 'Follow-up' });
    await t.make.appointmentType(w.group, { name: 'Vaccination', patientBookable: true });
    const list = await as(w.as.patient).get(TYPES).expect(200);
    expect(list.body.items).toMatchObject([{ name: 'Vaccination' }]);
    expect(list.body.items).toHaveLength(1);
  });

  it('have a sensible name and length', async () => {
    const wrong = async (body: object, path: string) => {
      const response = await as(w.as.clinic_admin).post(TYPES).send(body);
      expect(response.status).toBe(400);
      expect(response.body.fields).toEqual([{ path, message: expect.any(String) }]);
    };
    await wrong({ name: ' ', minutes: 20 }, 'name');
    await wrong({ name: 'Follow-up', minutes: 0 }, 'minutes');
    await wrong({ name: 'Follow-up', minutes: 12 }, 'minutes');
    await wrong({ name: 'Follow-up', minutes: 485 }, 'minutes');
  });

  it('keep their names apart, whatever the case', async () => {
    const first = await t.make.appointmentType(w.group, { name: 'Follow-up' });
    const second = await t.make.appointmentType(w.group, { name: 'Vaccination' });
    const taken = await as(w.as.clinic_admin).post(TYPES).send({ name: 'follow-UP', minutes: 20 });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('appointment-type-name-taken');
    const renamed = await as(w.as.clinic_admin)
      .patch(`${TYPES}/${second.id}`)
      .send({ version: 1, name: 'Follow-up' });
    expect(renamed.status).toBe(409);
    expect(renamed.body.code).toBe('appointment-type-name-taken');

    // A deleted type gives its name back.
    await as(w.as.clinic_admin).delete(`${TYPES}/${first.id}`).expect(204);
    await as(w.as.clinic_admin).post(TYPES).send({ name: 'Follow-up', minutes: 30 }).expect(201);
  });

  it('change only what is sent, and only from the version that was read', async () => {
    const type = await t.make.appointmentType(w.group, { name: 'Follow-up', minutes: 20 });
    const one = `${TYPES}/${type.id}`;
    const changed = await as(w.as.clinic_admin).patch(one).send({ version: 1, minutes: 30 });
    expect(changed.status).toBe(200);
    expect(changed.body).toEqual({
      id: type.id,
      name: 'Follow-up',
      minutes: 30,
      patientBookable: false,
      version: 2,
    });

    const stale = await as(w.as.clinic_admin)
      .patch(one)
      .send({ version: 1, patientBookable: true });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('version-conflict');
    const row = await t.prisma.appointmentType.findUniqueOrThrow({ where: { id: type.id } });
    expect(row).toMatchObject({ minutes: 30, patientBookable: false, version: 2 });
    await as(w.as.clinic_admin).patch(one).send({ minutes: 30 }).expect(400);
  });

  it('leave the list when deleted, and stay in the database', async () => {
    const type = await t.make.appointmentType(w.group);
    const one = `${TYPES}/${type.id}`;
    await as(w.as.clinic_admin).delete(one).expect(204);
    const list = await as(w.as.clinic_admin).get(TYPES).expect(200);
    expect(list.body.items).toEqual([]);
    const row = await t.prisma.appointmentType.findUniqueOrThrow({ where: { id: type.id } });
    expect(row.deletedAt).not.toBeNull();

    const again = await as(w.as.clinic_admin).delete(one);
    expect(again.status).toBe(404);
    expect(again.body.code).toBe('appointment-type-not-found');
    await as(w.as.clinic_admin).patch(one).send({ version: 2, minutes: 30 }).expect(404);
  });

  it('belong to one clinic group', async () => {
    const theirs = await clinicGroup(t.make);
    const mine = await t.make.appointmentType(w.group, { name: 'Follow-up' });
    const one = `${TYPES}/${mine.id}`;

    const list = await as(theirs.as.clinic_admin).get(TYPES).expect(200);
    expect(list.body.items).toEqual([]);
    await as(theirs.as.clinic_admin).patch(one).send({ version: 1, minutes: 5 }).expect(404);
    await as(theirs.as.clinic_admin).delete(one).expect(404);
    // The same name is free in another group.
    await as(theirs.as.clinic_admin)
      .post(TYPES)
      .send({ name: 'Follow-up', minutes: 20 })
      .expect(201);

    const row = await t.prisma.appointmentType.findUniqueOrThrow({ where: { id: mine.id } });
    expect(row).toMatchObject({ minutes: 20, version: 1, deletedAt: null });
  });
});
