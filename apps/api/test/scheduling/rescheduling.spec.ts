import { randomUUID } from 'node:crypto';
import { startApp, type TenantContext, type TestApp } from '../app';
import { APPOINTMENTS, asThePatient, bookingWorld, type BookingWorld } from './booking-world';

describe('rescheduling, confirming and no-shows', () => {
  let t: TestApp;
  let w: BookingWorld;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  const book = async (time: string, more: object = {}) => {
    const response = await as(w.as.front_desk)
      .post(APPOINTMENTS)
      .set('Idempotency-Key', randomUUID())
      .send(w.booking(time, more))
      .expect(201);
    return response.body as { id: string; version: number };
  };
  const move = (ctx: TenantContext, id: string, body: object) =>
    as(ctx).post(`${APPOINTMENTS}/${id}/reschedule`).send(body);
  const to = (time: string, more: object = {}) => ({
    version: 1,
    providerId: w.provider.id,
    startsAt: w.at(time),
    ...more,
  });
  const change = (ctx: TenantContext, id: string, what: 'confirm' | 'no-show' | 'cancel') =>
    as(ctx).post(`${APPOINTMENTS}/${id}/${what}`);
  const row = (id: string) => t.prisma.appointment.findUniqueOrThrow({ where: { id } });
  const eventTypes = async () =>
    (await t.prisma.outboxEvent.findMany({ orderBy: { id: 'asc' } })).map((event) => event.type);
  /** An appointment that began an hour ago, which no request could have booked. */
  const started = (more: object = {}) =>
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

  describe('rescheduling', () => {
    it('makes a new appointment that points at the old one, which is cancelled', async () => {
      const old = await book('09:00');
      await change(w.as.front_desk, old.id, 'confirm').expect(200);
      const { body } = await move(w.as.nurse, old.id, to('14:00', { version: 2 })).expect(201);

      expect(body).toMatchObject({
        rescheduledFromId: old.id,
        patient: { id: w.patient.id },
        type: { id: w.type.id },
        clinicId: w.north.id,
        providerId: w.provider.id,
        startsAt: w.at('14:00'),
        endsAt: w.at('14:20'),
        localTime: '14:00',
        // It was confirmed for the old time, not for this one.
        status: 'booked',
        source: 'moved',
        version: 1,
      });
      expect(body.id).not.toBe(old.id);
      expect(await row(old.id)).toMatchObject({
        status: 'cancelled',
        cancelledReason: 'Moved to another time',
        // The old row goes on saying how the patient first came to be booked.
        source: 'staff',
        version: 3,
        startsAt: new Date(w.at('09:00')),
      });
      expect(await row(body.id)).toMatchObject({
        bookedByAccountId: w.staff.nurse.account.id,
        idempotencyKey: null,
      });
    });

    it('publishes one event for the move, and records it', async () => {
      const old = await book('09:00');
      const { body } = await move(w.as.front_desk, old.id, to('14:00')).expect(201);

      expect(await eventTypes()).toEqual(['appointment.booked', 'appointment.rescheduled']);
      const event = await t.prisma.outboxEvent.findFirstOrThrow({
        where: { type: 'appointment.rescheduled' },
      });
      expect(event.payload).toEqual({
        appointmentId: body.id,
        patientId: w.patient.id,
        clinicId: w.north.id,
        providerId: w.provider.id,
        startsAt: w.at('14:00'),
        endsAt: w.at('14:20'),
        previous: {
          appointmentId: old.id,
          providerId: w.provider.id,
          startsAt: w.at('09:00'),
          endsAt: w.at('09:20'),
        },
      });
      const audits = await t.prisma.auditEvent.findMany({
        where: { action: 'appointment:reschedule' },
      });
      expect(audits).toMatchObject([
        { resourceId: old.id, resourceIds: [old.id, body.id], patientId: w.patient.id },
      ]);
    });

    it('does not count the appointment against its own new time', async () => {
      const old = await book('09:00');
      // 09:10 overlaps the time it gives up, with a provider who sees one patient at a time.
      await move(w.as.front_desk, old.id, to('09:10')).expect(201);
      expect(await t.prisma.appointment.count({ where: { status: 'booked' } })).toBe(1);
    });

    it('moves to another provider', async () => {
      const nurse = await w.secondProvider();
      const old = await book('09:00');
      const { body } = await move(
        w.as.front_desk,
        old.id,
        to('09:00', { providerId: nurse.id }),
      ).expect(201);
      expect(body.providerId).toBe(nurse.id);
      // The first provider's time is free again.
      await book('09:00');
    });

    it('leaves the appointment where it was when the new time is taken or not offered', async () => {
      const old = await book('09:00');
      await book('14:00');

      const taken = await move(w.as.front_desk, old.id, to('14:00'));
      expect(taken.status).toBe(409);
      expect(taken.body.code).toBe('slot-taken');
      const closed = await move(w.as.front_desk, old.id, to('18:00'));
      expect(closed.status).toBe(422);
      expect(closed.body.code).toBe('outside-availability');

      expect(await row(old.id)).toMatchObject({ status: 'booked', version: 1 });
      expect(await t.prisma.appointment.count()).toBe(2);
      expect(await eventTypes()).toEqual(['appointment.booked', 'appointment.booked']);
    });

    it('refuses an old version, and an appointment that was already moved or cancelled', async () => {
      const old = await book('09:00');
      await change(w.as.front_desk, old.id, 'confirm').expect(200);
      const stale = await move(w.as.front_desk, old.id, to('14:00'));
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('version-conflict');

      await move(w.as.front_desk, old.id, to('14:00', { version: 2 })).expect(201);
      const again = await move(w.as.front_desk, old.id, to('15:00', { version: 3 }));
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('invalid-transition');
      expect(await t.prisma.appointment.count()).toBe(2);
    });

    it('moves an appointment once when two people move it at the same moment', async () => {
      const old = await book('09:00');
      caller = w.as.front_desk;
      const send = (time: string) =>
        t.http().post(`${APPOINTMENTS}/${old.id}/reschedule`).send(to(time));
      const answers = await Promise.all([send('13:00'), send('14:00'), send('15:00')]);

      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409, 409]);
      expect(await t.prisma.appointment.count({ where: { status: 'booked' } })).toBe(1);
      expect(await t.prisma.appointment.count({ where: { rescheduledFromId: old.id } })).toBe(1);
    });

    it('lets patients move their own appointment, if they could have booked it', async () => {
      const own = await book('09:00');
      const stranger = asThePatient(await t.make.patient(w.group, [w.north]));
      await move(stranger, own.id, to('14:00')).expect(403);
      const moved = await move(w.as.patient, own.id, to('14:00')).expect(201);
      // Whoever moves it: the source of the first booking stays on the first row.
      expect(moved.body.source).toBe('moved');

      const inPerson = await t.make.appointmentType(w.group, { patientBookable: false });
      const other = await book('10:00', { typeId: inPerson.id });
      const refused = await move(w.as.patient, other.id, to('15:00'));
      expect(refused.status).toBe(422);
      expect(refused.body.code).toBe('not-bookable-online');
    });

    it('cannot be claimed by a row that replaced nothing, nor left out by one that did', async () => {
      const old = await started();
      const of = { patient: w.patient, clinic: w.north, provider: w.provider, type: w.type };
      await expect(t.make.appointment(of, { source: 'moved' })).rejects.toThrow(
        /appointments_moved_source/,
      );
      await expect(
        t.make.appointment(of, { rescheduledFromId: old.id, source: 'portal' }),
      ).rejects.toThrow(/appointments_moved_source/);
    });

    it('refuses a record that became inactive, which can still be cancelled', async () => {
      const old = await book('09:00');
      await t.prisma.patient.update({ where: { id: w.patient.id }, data: { status: 'inactive' } });

      const response = await move(w.as.front_desk, old.id, to('14:00'));
      expect(response.status).toBe(422);
      expect(response.body.code).toBe('patient-not-active');
      expect(await row(old.id)).toMatchObject({ status: 'booked', version: 1 });
      await change(w.as.front_desk, old.id, 'cancel')
        .send({ version: 1, reason: 'Record closed' })
        .expect(200);
    });

    it('answers 404 for an appointment of another clinic group', async () => {
      const old = await book('09:00');
      const theirs = await bookingWorld(t);
      const response = await move(theirs.as.front_desk, old.id, to('14:00'));
      expect(response.status).toBe(404);
      expect(await row(old.id)).toMatchObject({ status: 'booked', version: 1 });
    });

    it('finishes two moves that cross between two providers, again and again', async () => {
      const nurse = await w.secondProvider();
      const times = ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30'];
      // Each pair: one appointment with each provider in the morning, and each moves to the
      // other provider in the afternoon. One request needs the two locks in one order, and
      // its partner in the other.
      const pairs = [];
      for (const time of times) {
        pairs.push({
          time,
          withDoctor: await book(time),
          withNurse: await book(time, { providerId: nurse.id }),
        });
      }
      caller = w.as.front_desk;
      const afternoon = (time: string) => `${Number(time.slice(0, 2)) + 4}${time.slice(2)}`;
      const answers = await Promise.all(
        pairs.flatMap(({ time, withDoctor, withNurse }) => [
          t
            .http()
            .post(`${APPOINTMENTS}/${withDoctor.id}/reschedule`)
            .send(to(afternoon(time), { providerId: nurse.id })),
          t
            .http()
            .post(`${APPOINTMENTS}/${withNurse.id}/reschedule`)
            .send(to(afternoon(time))),
        ]),
      );

      expect(answers.map((answer) => answer.status)).toEqual(times.flatMap(() => [201, 201]));
      const standing = await t.prisma.appointment.findMany({ where: { status: 'booked' } });
      expect(standing).toHaveLength(12);
      expect(standing.every((appointment) => appointment.rescheduledFromId)).toBe(true);
      expect(standing.filter((appointment) => appointment.providerId === nurse.id)).toHaveLength(6);
    });
  });

  describe('confirming', () => {
    it('marks the appointment confirmed, and a repeat changes nothing', async () => {
      const booked = await book('09:00');
      const { body } = await change(w.as.patient, booked.id, 'confirm').expect(200);
      expect(body).toMatchObject({ id: booked.id, status: 'confirmed', version: 2 });

      const again = await change(w.as.front_desk, booked.id, 'confirm').expect(200);
      expect(again.body).toMatchObject({ status: 'confirmed', version: 2 });
      // Reminders ask Scheduling whether an appointment stands. Confirming is no event.
      expect(await eventTypes()).toEqual(['appointment.booked']);
      // So the audit log is the record of who confirmed, under a name of its own.
      const audits = await t.prisma.auditEvent.findMany({
        where: { action: 'appointment:confirm' },
      });
      expect(audits).toMatchObject([
        { resourceId: booked.id, patientId: w.patient.id, actorKind: 'patient' },
      ]);
      expect(await t.prisma.auditEvent.count({ where: { action: 'appointment:book' } })).toBe(1);
    });

    it('refuses an appointment that is cancelled', async () => {
      const booked = await book('09:00');
      await change(w.as.front_desk, booked.id, 'cancel')
        .send({ version: 1, reason: 'Away' })
        .expect(200);
      const response = await change(w.as.front_desk, booked.id, 'confirm');
      expect(response.status).toBe(409);
      expect(response.body.code).toBe('invalid-transition');
    });
  });

  describe('once the start has passed', () => {
    it.each(['front_desk', 'patient'] as const)(
      'the appointment is not cancelled, moved or confirmed by the %s',
      async (who) => {
        const missed = await started();
        const cancelled = await change(w.as[who], missed.id, 'cancel').send({
          version: 1,
          reason: 'Could not come',
        });
        const moved = await move(w.as[who], missed.id, to('14:00'));
        const confirmed = await change(w.as[who], missed.id, 'confirm');

        for (const response of [cancelled, moved, confirmed]) {
          expect(response.status).toBe(409);
          expect(response.body.code).toBe('invalid-transition');
        }
        expect(await row(missed.id)).toMatchObject({ status: 'booked', version: 1 });
        expect(await t.prisma.appointment.count()).toBe(1);
        expect(await eventTypes()).toEqual([]);
        // What is left is to say that the patient did not come.
        await change(w.as.front_desk, missed.id, 'no-show').expect(200);
      },
    );
  });

  describe('a no-show', () => {
    it('cannot be recorded before the appointment starts', async () => {
      const booked = await book('09:00');
      const response = await change(w.as.front_desk, booked.id, 'no-show');
      expect(response.status).toBe(422);
      expect(response.body.code).toBe('not-started-yet');
      expect(await row(booked.id)).toMatchObject({ status: 'booked', version: 1 });
    });

    it('is recorded after the start, with an event, and a repeat changes nothing', async () => {
      const missed = await started({ status: 'confirmed' });
      const { body } = await change(w.as.nurse, missed.id, 'no-show').expect(200);
      expect(body).toMatchObject({ id: missed.id, status: 'no_show', version: 2 });

      await change(w.as.front_desk, missed.id, 'no-show').expect(200);
      expect(await eventTypes()).toEqual(['appointment.no-show']);
      const audits = await t.prisma.auditEvent.findMany({
        where: { action: 'appointment:no-show' },
      });
      expect(audits).toMatchObject([{ resourceId: missed.id, patientId: w.patient.id }]);
      expect(await t.prisma.auditEvent.count({ where: { action: 'appointment:check-in' } })).toBe(
        0,
      );
    });

    it('is the end: the appointment cannot be cancelled, confirmed or moved afterwards', async () => {
      const missed = await started();
      await change(w.as.front_desk, missed.id, 'no-show').expect(200);

      const cancelled = await change(w.as.front_desk, missed.id, 'cancel').send({
        version: 2,
        reason: 'Late',
      });
      const confirmed = await change(w.as.front_desk, missed.id, 'confirm');
      const moved = await move(w.as.front_desk, missed.id, to('14:00', { version: 2 }));
      for (const response of [cancelled, confirmed, moved]) {
        expect(response.status).toBe(409);
        expect(response.body.code).toBe('invalid-transition');
      }
    });

    it('is for the people who check patients in, not for physicians or patients', async () => {
      const missed = await started();
      await change(w.as.physician, missed.id, 'no-show').expect(403);
      await change(w.as.patient, missed.id, 'no-show').expect(403);
      expect(await row(missed.id)).toMatchObject({ status: 'booked' });
    });
  });
});
