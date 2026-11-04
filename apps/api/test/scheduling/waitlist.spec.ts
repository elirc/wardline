import { addDays, localDateAt } from '@wardline/time';
import { startApp, type TestApp } from '../app';
import { asThePatient, CHICAGO } from './booking-world';
import { WAITLIST, waitlistWorld, type WaitlistWorld } from './waitlist-world';

describe('the waiting list', () => {
  let t: TestApp;
  let w: WaitlistWorld;
  const list = (ctx = w.as.front_desk) => w.as(ctx).get(`${WAITLIST}?clinicId=${w.north.id}`);
  const audits = (where: object) =>
    t.prisma.auditEvent.findMany({ where: { action: 'waitlist:manage', ...where } });

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => w.caller() });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await waitlistWorld(t);
  });

  it('takes a patient on, and lists whoever has waited longest first', async () => {
    const first = await w.as(w.as.nurse).post(WAITLIST).send(w.entry());
    expect(first.status).toBe(201);
    expect(first.body).toEqual({
      id: expect.any(String),
      clinicId: w.north.id,
      patient: { id: w.patient.id, name: 'Nora Quist', recordNumber: w.patient.recordNumber },
      typeId: w.type.id,
      providerId: null,
      earliest: w.monday,
      latest: addDays(w.monday, 6),
      createdAt: expect.any(String),
      offer: null,
    });
    // Omar asks for himself, and for Dr Abara.
    const own = w.entry({ patientId: w.omar.id, providerId: w.provider.id });
    const second = await w.as(w.asOmar).post(WAITLIST).send(own).expect(201);
    expect(second.body.providerId).toBe(w.provider.id);

    const { body } = await list().expect(200);
    expect(body.items.map((item: { id: string }) => item.id)).toEqual([
      first.body.id,
      second.body.id,
    ]);
    expect(body.items[0]).toEqual(first.body);

    // Who was put on the list, and whose names the list showed.
    const made = await audits({ resourceType: 'waitlist-entry' });
    expect(made.map((entry) => entry.patientId).sort()).toEqual([w.patient.id, w.omar.id].sort());
    const [shown] = await audits({ resourceType: 'patient' });
    expect(shown?.resourceIds.sort()).toEqual([w.patient.id, w.omar.id].sort());
  });

  it('shows a patient their own entries and nobody else’s', async () => {
    await w.join(w.patient);
    const mine = await w.join(w.omar);
    const { body } = await list(w.asOmar).expect(200);
    expect(body.items.map((item: { id: string }) => item.id)).toEqual([mine]);
    expect(JSON.stringify(body)).not.toContain('Quist');
  });

  it('takes a patient once for a type at a clinic, and again after they left the list', async () => {
    const id = await w.join(w.patient);
    const again = await w.as(w.as.front_desk).post(WAITLIST).send(w.entry());
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('already-waiting');

    // Another type is another wait.
    const other = await t.make.appointmentType(w.group, { minutes: 40 });
    await w.join(w.patient, { typeId: other.id });

    await w.as(w.as.patient).delete(`${WAITLIST}/${id}`).expect(204);
    await w.as(w.as.patient).delete(`${WAITLIST}/${id}`).expect(204);
    expect((await list().expect(200)).body.items).toHaveLength(1);
    await w.as(w.as.front_desk).post(WAITLIST).send(w.entry()).expect(201);
    expect(await t.prisma.waitlistEntry.count()).toBe(3);
  });

  it('refuses dates that are over or the wrong way round', async () => {
    const today = localDateAt(new Date(), CHICAGO);
    const past = { earliest: addDays(today, -7), latest: addDays(today, -1) };
    const over = await w.as(w.as.front_desk).post(WAITLIST).send(w.entry(past));
    expect(over.status).toBe(400);
    expect(over.body.fields).toEqual([expect.objectContaining({ path: 'latest' })]);

    const crossed = { earliest: addDays(today, 9), latest: addDays(today, 8) };
    await w.as(w.as.front_desk).post(WAITLIST).send(w.entry(crossed)).expect(400);
    // A wait that ends today still has today.
    const ends = { earliest: addDays(today, -7), latest: today };
    await w.as(w.as.front_desk).post(WAITLIST).send(w.entry(ends)).expect(201);
  });

  it('refuses what could never become a booking', async () => {
    const post = (body: object, ctx = w.as.front_desk) => w.as(ctx).post(WAITLIST).send(body);
    const unknown = '0197a5b0-0000-7000-8000-00000000000a';
    const noType = await post(w.entry({ typeId: unknown }));
    expect([noType.status, noType.body.code]).toEqual([404, 'appointment-type-not-found']);
    const noProvider = await post(w.entry({ providerId: unknown }));
    expect([noProvider.status, noProvider.body.code]).toEqual([404, 'provider-not-found']);
    const noClinic = await post(w.entry({ clinicId: unknown }), w.as.patient);
    expect(noClinic.status).toBe(404);

    // Staff may put a patient down for a type that patients cannot book themselves.
    const staffOnly = await t.make.appointmentType(w.group, { patientBookable: false });
    const alone = await post(w.entry({ typeId: staffOnly.id }), w.as.patient);
    expect([alone.status, alone.body.code]).toEqual([422, 'not-bookable-online']);
    await post(w.entry({ typeId: staffOnly.id })).expect(201);

    await t.prisma.patient.update({ where: { id: w.omar.id }, data: { status: 'inactive' } });
    const inactive = await post(w.entry({ patientId: w.omar.id }));
    expect([inactive.status, inactive.body.code]).toEqual([422, 'patient-not-active']);

    // A patient of the south clinic, who asks for a place at the north clinic.
    const elsewhere = await t.make.patient(w.group, [w.south]);
    const notHere = await post(w.entry({ patientId: elsewhere.id }), asThePatient(elsewhere));
    expect([notHere.status, notHere.body.code]).toEqual([422, 'patient-not-at-clinic']);
    expect(await t.prisma.waitlistEntry.count()).toBe(1);
  });

  it('is managed by the staff of the clinic and by the patient, and by nobody else', async () => {
    const id = await w.join(w.patient);
    const southDesk = await w.southDesk();
    await w
      .as(southDesk)
      .post(WAITLIST)
      .send(w.entry({ patientId: w.omar.id }))
      .expect(403);
    await list(southDesk).expect(403);
    await w.as(southDesk).delete(`${WAITLIST}/${id}`).expect(403);
    await w.as(w.asOmar).delete(`${WAITLIST}/${id}`).expect(403);
    await w.as(w.asOmar).post(WAITLIST).send(w.entry()).expect(403);
    await w
      .as(w.as.front_desk)
      .delete(`${WAITLIST}/${'0197a5b0-0000-7000-8000-00000000000a'}`)
      .expect(404);

    const row = await t.prisma.waitlistEntry.findUniqueOrThrow({ where: { id } });
    expect(row.deletedAt).toBeNull();
    expect(await t.prisma.waitlistEntry.count()).toBe(1);
    const denied = await t.prisma.auditEvent.count({
      where: { action: 'waitlist:manage', outcome: 'denied' },
    });
    expect(denied).toBeGreaterThanOrEqual(5);
  });
});
