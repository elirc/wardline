import { startApp, type TenantContext, type TestApp } from '../app';
import { makeWorld, type World } from './world';

describe('registering a known patient at another clinic', () => {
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

  const REGISTER = 'patient:register-at-clinic';
  // Byron is registered at South only.
  const byron = () => ({
    clinicId: w.north.id,
    givenName: 'Ada',
    familyName: 'Byron',
    dateOfBirth: '1985-12-10',
  });
  const register = (body: object, patient: { id: string } = w.byron) =>
    t.http().post(`/api/v1/patients/${patient.id}/clinics`).send(body);
  const audits = (where: object = {}) =>
    t.prisma.auditEvent.findMany({
      // The guard files a refusal under the route's permission, the service under the name
      // of the act.
      where: { action: { in: ['patient:create', REGISTER] }, ...where },
      orderBy: { id: 'asc' },
    });
  const registrations = (patient: { id: string } = w.byron) =>
    t.prisma.patientClinic.findMany({ where: { patientId: patient.id }, orderBy: { id: 'asc' } });
  const versionOf = async (patient: { id: string } = w.byron) =>
    (await t.prisma.patient.findUniqueOrThrow({ where: { id: patient.id } })).version;
  /** A refusal as the caller sees it, without the part that differs for every request. */
  const answer = ({ requestId: _, ...problem }: Record<string, unknown>) => problem;

  it('opens the record to the clinic, with a history entry, an audit row and an event', async () => {
    caller = w.staff('nurse');
    await t.http().get(`/api/v1/patients/${w.byron.id}`).expect(403);

    caller = w.staff('front_desk');
    const { body } = await register(byron()).expect(200);
    expect(body).toMatchObject({
      id: w.byron.id,
      version: 2,
      clinics: [
        { id: w.north.id, name: 'North' },
        { id: w.south.id, name: 'South' },
      ],
      identity: { givenName: 'Ada', familyName: 'Byron', dateOfBirth: '1985-12-10' },
    });

    const rows = await registrations();
    expect(rows.map((row) => row.clinicId)).toEqual([w.south.id, w.north.id]);
    const added = rows[1]?.id;
    expect(await t.prisma.patientRecordVersion.findMany()).toMatchObject([
      {
        patientId: w.byron.id,
        entityType: 'patient-clinic',
        entityId: added,
        fieldGroup: 'identity',
        changedBy: expect.any(String),
        before: null,
        after: { clinicId: w.north.id },
      },
    ]);
    expect(await audits()).toMatchObject([
      {
        action: REGISTER,
        resourceType: 'patient-clinic',
        resourceId: added,
        patientId: w.byron.id,
        clinicId: w.north.id,
        actorRoles: ['front_desk'],
        fieldGroups: ['identity'],
        outcome: 'allowed',
      },
    ]);
    expect(await t.prisma.outboxEvent.findMany()).toMatchObject([
      { type: 'patient.registered', payload: { patientId: w.byron.id, clinicId: w.north.id } },
    ]);
    // It needs no consent to share, and records none.
    expect(await t.prisma.consent.count()).toBe(0);

    // The history shows it, and the nurse can now read the record.
    const history = await t.http().get(`/api/v1/patients/${w.byron.id}/history`).expect(200);
    expect(history.body.items).toMatchObject([
      { entityType: 'patient-clinic', fieldGroup: 'identity', after: { clinicId: w.north.id } },
    ]);
    caller = w.staff('nurse');
    await t.http().get(`/api/v1/patients/${w.byron.id}`).expect(200);
  });

  it('is for the front desk of the clinic that is added', async () => {
    for (const role of ['physician', 'nurse', 'billing', 'clinic_admin'] as const) {
      caller = w.staff(role);
      await register(byron()).expect(403);
    }
    caller = w.portal(w.byron);
    await register(byron()).expect(403);
    caller = w.operator();
    await register(byron()).expect(403);
    // The front desk of South may not put Lovelace on North's books, or on the books of a
    // clinic in another group.
    caller = w.staff('front_desk', w.south);
    const lovelace = { ...byron(), familyName: 'Lovelace' };
    const foreignClinic = await t.make.clinic(w.otherGroup);
    await register(lovelace, w.lovelace).expect(403);
    await register({ ...lovelace, clinicId: foreignClinic.id }, w.lovelace).expect(403);

    expect(await registrations()).toHaveLength(1);
    expect(await registrations(w.lovelace)).toHaveLength(1);
    const refused = await audits({ outcome: 'denied' });
    expect(refused).toHaveLength(8);
    expect(
      refused
        .slice(0, 6)
        .every((row) => row.resourceType === 'route' && row.action === 'patient:create'),
    ).toBe(true);
    expect(refused.slice(6)).toMatchObject([
      // The roles recorded are the ones held at the clinic named, and there are none.
      { action: REGISTER, resourceId: w.lovelace.id, clinicId: w.north.id, actorRoles: [] },
      { action: REGISTER, resourceId: w.lovelace.id, clinicId: foreignClinic.id },
    ]);
  });

  it('wants the name and the date of birth, and says nothing about which was wrong', async () => {
    caller = w.staff('front_desk');
    const unknown = await register(byron(), { id: w.group.id }).expect(404);
    const foreign = await register({ ...byron(), familyName: 'Babbage' }, w.foreign).expect(404);
    const wrongDate = await register({ ...byron(), dateOfBirth: '1985-12-11' }).expect(404);
    const wrongName = await register({ ...byron(), familyName: 'Lovelace' }).expect(404);
    const wrongGiven = await register({ ...byron(), givenName: 'Augusta' }).expect(404);

    expect(answer(unknown.body)).toMatchObject({ status: 404, code: 'patient-not-found' });
    for (const refusal of [foreign, wrongDate, wrongName, wrongGiven]) {
      expect(answer(refusal.body)).toEqual(answer(unknown.body));
    }
    expect(await registrations()).toHaveLength(1);
    expect(await versionOf()).toBe(1);
    expect(await t.prisma.patientRecordVersion.count()).toBe(0);
    // A real patient's trail shows each attempt. An ID that found nobody names no patient.
    expect(await audits()).toMatchObject([
      {
        action: REGISTER,
        outcome: 'denied',
        patientId: null,
        resourceId: w.group.id,
        clinicId: w.north.id,
      },
      { outcome: 'denied', patientId: null, resourceId: w.foreign.id },
      { outcome: 'denied', patientId: w.byron.id, resourceId: w.byron.id, clinicId: w.north.id },
      { outcome: 'denied', patientId: w.byron.id },
      { outcome: 'denied', patientId: w.byron.id },
    ]);
    expect(await t.prisma.auditEvent.count({ where: { clinicGroupId: w.otherGroup.id } })).toBe(0);

    // Upper and lower case are the same name.
    await register({ ...byron(), givenName: ' ada ', familyName: 'BYRON' }).expect(200);
    await register({ clinicId: w.north.id, givenName: 'Ada', familyName: 'Byron' }).expect(400);
    await register({ ...byron(), clinicId: 'north' }).expect(400);
  });

  it('refuses a restricted or a merged patient like an unknown one, and names an inactive one', async () => {
    caller = w.staff('front_desk');
    const unknown = await register(byron(), { id: w.group.id }).expect(404);

    await t.prisma.patient.update({ where: { id: w.byron.id }, data: { restricted: true } });
    const restricted = await register(byron()).expect(404);
    expect(answer(restricted.body)).toEqual(answer(unknown.body));
    expect(await audits({ patientId: w.byron.id })).toMatchObject([{ outcome: 'denied' }]);

    await t.prisma.patient.update({
      where: { id: w.byron.id },
      data: { restricted: false, mergedIntoId: w.both.id },
    });
    const merged = await register(byron()).expect(404);
    expect(answer(merged.body)).toEqual(answer(unknown.body));
    // A merged record is a patient of this group, and its trail shows the attempt.
    expect(await audits({ patientId: w.byron.id })).toHaveLength(2);

    await t.prisma.patient.update({
      where: { id: w.byron.id },
      data: { mergedIntoId: null, status: 'inactive' },
    });
    const inactive = await register(byron()).expect(422);
    expect(inactive.body.code).toBe('patient-inactive');
    // The one refusal with a name of its own is recorded like the others.
    expect(await audits({ patientId: w.byron.id })).toMatchObject([
      { action: REGISTER, outcome: 'denied' },
      { action: REGISTER, outcome: 'denied' },
      { action: REGISTER, outcome: 'denied', resourceId: w.byron.id, clinicId: w.north.id },
    ]);
    expect(await audits({ outcome: 'allowed' })).toEqual([]);

    expect(await registrations()).toHaveLength(1);
    expect(await versionOf()).toBe(1);
  });

  it('adds the clinic once when two people do it at once, or one does it again', async () => {
    caller = w.staff('front_desk');
    const answers = await Promise.all([register(byron()), register(byron())]);
    expect(answers.map((response) => response.status)).toEqual([200, 200]);
    const again = await register(byron()).expect(200);

    expect(again.body.version).toBe(2);
    expect(await registrations()).toHaveLength(2);
    expect(await t.prisma.patientRecordVersion.count()).toBe(1);
    expect(await audits()).toMatchObject([
      { action: REGISTER, resourceType: 'patient-clinic', outcome: 'allowed' },
    ]);
    expect(await t.prisma.outboxEvent.count()).toBe(1);

    // Someone who is already at the clinic gets the record, and nothing changes.
    const known = { ...byron(), familyName: 'Lovelace' };
    const same = await register(known, w.lovelace).expect(200);
    expect(same.body.version).toBe(1);
    expect(await registrations(w.lovelace)).toHaveLength(1);
  });
});
