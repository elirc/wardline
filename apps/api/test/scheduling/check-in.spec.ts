import { AppointmentsService } from '../../src/modules/scheduling';
import { startApp, type TenantContext, type TestApp } from '../app';
import { APPOINTMENTS, bookingWorld, type BookingWorld } from './booking-world';

describe('checking a patient in', () => {
  let t: TestApp;
  let w: BookingWorld;
  let caller: TenantContext | null = null;
  const checkIn = (ctx: TenantContext, id: string) => {
    caller = ctx;
    return t.http().post(`${APPOINTMENTS}/${id}/check-in`);
  };
  const row = (id: string) => t.prisma.appointment.findUniqueOrThrow({ where: { id } });
  /** An appointment that no request could have booked: it began an hour ago, or when the test says. */
  const appointment = (more: object = {}) =>
    t.make.appointment(
      { patient: w.patient, clinic: w.north, provider: w.provider, type: w.type },
      { startsAt: new Date(Date.now() - 3_600_000), ...more },
    );

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await bookingWorld(t);
  });

  it.each(['booked', 'confirmed'] as const)(
    'moves a %s appointment to checked in',
    async (status) => {
      const arrived = await appointment({ status });
      const { body } = await checkIn(w.as.front_desk, arrived.id).expect(200);

      expect(body).toMatchObject({ id: arrived.id, status: 'checked_in', version: 2 });
      const audits = await t.prisma.auditEvent.findMany({
        where: { action: 'appointment:check-in' },
      });
      expect(audits).toMatchObject([
        {
          resourceId: arrived.id,
          patientId: w.patient.id,
          clinicId: w.north.id,
          outcome: 'allowed',
        },
      ]);
      // Nobody waits for this as an event. Whoever needs the status asks Scheduling.
      expect(await t.prisma.outboxEvent.count()).toBe(0);
    },
  );

  it('changes nothing when it is repeated', async () => {
    const arrived = await appointment();
    await checkIn(w.as.front_desk, arrived.id).expect(200);
    const again = await checkIn(w.as.nurse, arrived.id).expect(200);

    expect(again.body).toMatchObject({ status: 'checked_in', version: 2 });
    expect(await t.prisma.auditEvent.count({ where: { action: 'appointment:check-in' } })).toBe(1);
  });

  it('is possible from the first moment of the day at the clinic, and not before', async () => {
    const monday = await appointment({ startsAt: new Date(w.at('09:00')) });
    const service = t.app.get(AppointmentsService);
    const midnight = new Date(w.at('00:00'));

    await expect(
      service.checkIn(w.as.front_desk, monday.id, new Date(midnight.getTime() - 1)),
    ).rejects.toMatchObject({ status: 422, code: 'too-early-to-check-in' });
    expect(await row(monday.id)).toMatchObject({ status: 'booked', version: 1 });

    const early = await service.checkIn(w.as.front_desk, monday.id, midnight);
    expect(early.status).toBe('checked_in');
  });

  it('refuses an appointment of another day over HTTP, with a code that says why', async () => {
    const monday = await appointment({ startsAt: new Date(w.at('09:00')) });
    const response = await checkIn(w.as.front_desk, monday.id);

    expect(response.status).toBe(422);
    expect(response.body.code).toBe('too-early-to-check-in');
  });

  it('is the only way on: afterwards the appointment is not cancelled or missed', async () => {
    const arrived = await appointment();
    await checkIn(w.as.front_desk, arrived.id).expect(200);
    caller = w.as.front_desk;

    const cancelled = await t
      .http()
      .post(`${APPOINTMENTS}/${arrived.id}/cancel`)
      .send({ version: 2, reason: 'Left again' });
    const missed = await t.http().post(`${APPOINTMENTS}/${arrived.id}/no-show`);
    for (const response of [cancelled, missed]) {
      expect(response.status).toBe(409);
      expect(response.body.code).toBe('invalid-transition');
    }
  });

  it.each(['cancelled', 'no_show', 'completed'] as const)(
    'refuses an appointment that is %s',
    async (status) => {
      const over = await appointment({ status });
      const response = await checkIn(w.as.front_desk, over.id);

      expect(response.status).toBe(409);
      expect(response.body.code).toBe('invalid-transition');
      expect(await row(over.id)).toMatchObject({ status, version: 1 });
    },
  );

  it('is for the nurse and the front desk of the clinic, and for nobody else', async () => {
    const arrived = await appointment();
    await checkIn(w.as.physician, arrived.id).expect(403);
    await checkIn(w.as.patient, arrived.id).expect(403);
    await checkIn(await w.southDesk(), arrived.id).expect(403);

    expect(await row(arrived.id)).toMatchObject({ status: 'booked', version: 1 });
  });
});
