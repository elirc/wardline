import { randomUUID } from 'node:crypto';
import { addDays } from '@wardline/time';
import { SlotReservations, type ReservedSlot } from '../../src/modules/scheduling';
import { Database } from '../../src/platform/database';
import { startApp, type TenantContext, type TestApp } from '../app';
import {
  APPOINTMENTS,
  asThePatient,
  bookingWorld,
  CHICAGO,
  type BookingWorld,
} from './booking-world';
import { asStaff } from './world';

describe('booking and cancelling', () => {
  let t: TestApp;
  let w: BookingWorld;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  const book = (ctx: TenantContext, body: object, key: string = randomUUID()) =>
    as(ctx).post(APPOINTMENTS).set('Idempotency-Key', key).send(body);
  const cancel = (ctx: TenantContext, id: string, version: number, reason = 'Feeling better') =>
    as(ctx).post(`${APPOINTMENTS}/${id}/cancel`).send({ version, reason });
  const audits = (action: string) =>
    t.prisma.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } });
  const events = () => t.prisma.outboxEvent.findMany({ orderBy: { id: 'asc' } });
  const freeTimes = async () => {
    const query = new URLSearchParams({
      clinicId: w.north.id,
      typeId: w.type.id,
      from: w.monday,
      to: w.monday,
    });
    const { body } = await as(w.as.front_desk).get(`/api/v1/slots?${query}`).expect(200);
    return (body.items as { localTime: string }[]).map((slot) => slot.localTime);
  };

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await bookingWorld(t);
  });

  it('books a slot, and answers with the appointment in the clinic’s zone', async () => {
    const { body } = await book(w.as.front_desk, w.booking('09:00')).expect(201);

    expect(body).toEqual({
      id: expect.any(String),
      clinicId: w.north.id,
      timeZone: CHICAGO,
      providerId: w.provider.id,
      type: { id: w.type.id, name: 'Check-up', minutes: 20 },
      patient: { id: w.patient.id, name: 'Nora Quist', recordNumber: w.patient.recordNumber },
      startsAt: w.at('09:00'),
      endsAt: w.at('09:20'),
      localDate: w.monday,
      localTime: '09:00',
      status: 'booked',
      source: 'staff',
      version: 1,
      rescheduledFromId: null,
      cancelledReason: null,
    });
    const row = await t.prisma.appointment.findUniqueOrThrow({ where: { id: body.id } });
    expect(row).toMatchObject({
      clinicGroupId: w.group.id,
      bookedByAccountId: w.staff.front_desk.account.id,
      status: 'booked',
    });
  });

  it('records who booked for whom, and publishes an event of IDs and times only', async () => {
    const { body } = await book(w.as.front_desk, w.booking('09:00')).expect(201);

    expect(await audits('appointment:book')).toMatchObject([
      {
        outcome: 'allowed',
        resourceType: 'appointment',
        resourceId: body.id,
        patientId: w.patient.id,
        clinicId: w.north.id,
        actorAccountId: w.staff.front_desk.account.id,
      },
    ]);
    const [event, ...more] = await events();
    expect(more).toEqual([]);
    expect(event).toMatchObject({ type: 'appointment.booked', clinicGroupId: w.group.id });
    expect(event?.payload).toEqual({
      appointmentId: body.id,
      patientId: w.patient.id,
      clinicId: w.north.id,
      providerId: w.provider.id,
      startsAt: w.at('09:00'),
      endsAt: w.at('09:20'),
    });
  });

  it('takes the slot out of slot search, and refuses a second booking of it', async () => {
    expect((await freeTimes()).slice(0, 2)).toEqual(['09:00', '09:20']);
    await book(w.as.front_desk, w.booking('09:00')).expect(201);
    expect((await freeTimes()).slice(0, 2)).toEqual(['09:20', '09:40']);

    const second = await book(w.as.nurse, w.booking('09:00'));
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('slot-taken');
    // A booking that only partly overlaps takes the place as well.
    const overlapping = await book(w.as.nurse, w.booking('09:10'));
    expect(overlapping.body.code).toBe('slot-taken');
    expect(await t.prisma.appointment.count()).toBe(1);
  });

  it('fills a session for four patients four times', async () => {
    await t.prisma.providerAvailability.updateMany({ data: { capacity: 4 } });
    for (let place = 0; place < 4; place += 1) {
      await book(w.as.front_desk, w.booking('09:00')).expect(201);
    }
    const fifth = await book(w.as.front_desk, w.booking('09:00'));
    expect(fifth.body.code).toBe('slot-taken');
  });

  describe('outside the provider’s availability', () => {
    const refused = async (body: object, ctx = w.as.front_desk) => {
      const response = await book(ctx, body);
      expect(response.status).toBe(422);
      expect(response.body.code).toBe('outside-availability');
      expect(await t.prisma.appointment.count()).toBe(0);
      expect(await events()).toEqual([]);
    };

    it('refuses a time before the hours start', () => refused(w.booking('08:40')));
    it('refuses a time that runs past the end of the hours', () => refused(w.booking('16:50')));
    it('refuses a time off the five-minute grid', () => refused(w.booking('09:02')));
    it('refuses a day the provider does not work', () =>
      refused(w.booking('09:00', { startsAt: w.at('09:00', addDays(w.monday, 1)) })));
    it('refuses a time that has passed', () =>
      refused(w.booking('09:00', { startsAt: w.at('09:00', addDays(w.monday, -14)) })));

    it('refuses a date on which the hours no longer apply', async () => {
      await t.prisma.providerAvailability.updateMany({
        data: { validTo: new Date(`${addDays(w.monday, -1)}T00:00:00Z`) },
      });
      await refused(w.booking('09:00'));
    });

    it('refuses a day after the provider’s role at the clinic has ended', async () => {
      await t.prisma.staffAssignment.updateMany({
        where: { staffMemberId: w.staff.physician.staffMember.id },
        data: { endsOn: new Date(`${addDays(w.monday, -1)}T00:00:00Z`) },
      });
      await refused(w.booking('09:00'));
    });

    describe('on the evening of a role’s last or first day, which is the next day in UTC', () => {
      const role = (data: { startsOn?: Date; endsOn?: Date }) =>
        t.prisma.staffAssignment.updateMany({
          where: { staffMemberId: w.staff.physician.staffMember.id },
          data,
        });
      const midnightUtc = (date: string) => new Date(`${date}T00:00:00Z`);
      beforeEach(async () => {
        await t.prisma.providerAvailability.updateMany({
          data: { endsLocal: new Date('1970-01-01T22:00:00Z') },
        });
      });

      it('books 20:00 on the last day of the role, by the clinic’s calendar', async () => {
        await role({ endsOn: midnightUtc(w.monday) });
        expect(w.at('20:00').slice(0, 10)).toBe(addDays(w.monday, 1));
        await book(w.as.front_desk, w.booking('20:00')).expect(201);
      });

      it('refuses 20:00 on the day before the role starts', async () => {
        await role({ startsOn: midnightUtc(addDays(w.monday, 1)) });
        await refused(w.booking('20:00'));
      });
    });

    it('refuses a clinic where the provider is not a physician or a nurse', async () => {
      // Dr Abara also covers the front desk at the south clinic, and somebody gave them hours.
      await t.prisma.staffAssignment.create({
        data: {
          clinicGroupId: w.group.id,
          staffMemberId: w.staff.physician.staffMember.id,
          clinicId: w.south.id,
          role: 'front_desk',
          startsOn: new Date('2026-01-01'),
        },
      });
      await t.make.availability(w.provider, w.south, { weekday: 1 });
      const patient = await t.make.patient(w.group, [w.south]);
      await refused(
        w.booking('11:00', { patientId: patient.id, clinicId: w.south.id }),
        await w.southDesk(),
      );
    });

    it('refuses a time when the provider is away, even partly', async () => {
      await t.prisma.availabilityException.create({
        data: {
          clinicGroupId: w.group.id,
          providerId: w.provider.id,
          clinicId: w.north.id,
          startsAt: new Date(w.at('09:10')),
          endsAt: new Date(w.at('10:00')),
          reason: 'Training',
        },
      });
      await refused(w.booking('09:00'));
      await book(w.as.front_desk, w.booking('10:00')).expect(201);
    });
  });

  it('counts a provider’s bookings at another clinic: a provider is one person', async () => {
    const roles = <R extends 'physician' | 'front_desk'>(role: R) => [
      { clinic: w.north, role },
      { clinic: w.south, role },
    ];
    const doctor = await t.make.staff(w.group, roles('physician'));
    const provider = await t.make.provider(doctor.staffMember);
    await t.make.availability(provider, w.north, { weekday: 1 });
    await t.make.availability(provider, w.south, { weekday: 1 });
    const patient = await t.make.patient(w.group, [w.north, w.south]);
    const desk = asStaff(await t.make.staff(w.group, roles('front_desk')), ...roles('front_desk'));
    const body = { patientId: patient.id, providerId: provider.id };

    // 10:00 in Chicago is 09:00 in Denver, where the south clinic is.
    await book(desk, w.booking('10:00', body)).expect(201);
    const same = await book(desk, w.booking('10:00', { ...body, clinicId: w.south.id }));
    expect(same.status).toBe(409);
    expect(same.body.code).toBe('slot-taken');
    const later = await book(desk, w.booking('11:00', { ...body, clinicId: w.south.id }));
    expect(later.status).toBe(201);
    expect(later.body).toMatchObject({ timeZone: 'America/Denver', localTime: '10:00' });
  });

  describe('the Idempotency-Key', () => {
    it('makes a repeated request answer with the first appointment', async () => {
      const key = randomUUID();
      const first = await book(w.as.front_desk, w.booking('09:00'), key).expect(201);
      const again = await book(w.as.front_desk, w.booking('09:00'), key).expect(201);

      expect(again.body).toEqual(first.body);
      expect(await t.prisma.appointment.count()).toBe(1);
      expect(await events()).toHaveLength(1);
    });

    it('makes identical requests at the same moment book once', async () => {
      const key = randomUUID();
      caller = w.as.front_desk;
      const send = () =>
        t.http().post(APPOINTMENTS).set('Idempotency-Key', key).send(w.booking('09:00'));
      const answers = await Promise.all([send(), send(), send()]);

      expect(answers.map((answer) => answer.status)).toEqual([201, 201, 201]);
      expect(new Set(answers.map((answer) => answer.body.id)).size).toBe(1);
      expect(await t.prisma.appointment.count()).toBe(1);
    });

    it('cannot be used again for a different booking', async () => {
      const key = randomUUID();
      await book(w.as.front_desk, w.booking('09:00'), key).expect(201);
      const other = await book(w.as.front_desk, w.booking('11:00'), key);

      expect(other.status).toBe(409);
      expect(other.body.code).toBe('idempotency-key-reused');
      expect(await t.prisma.appointment.count()).toBe(1);
    });

    it('belongs to one account: a colleague may happen to send the same one', async () => {
      const key = 'desk-terminal-1';
      await book(w.as.front_desk, w.booking('09:00'), key).expect(201);
      await book(w.as.nurse, w.booking('11:00'), key).expect(201);
    });

    it('is required', async () => {
      const response = await as(w.as.front_desk).post(APPOINTMENTS).send(w.booking('09:00'));
      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        code: 'invalid-request',
        fields: [{ path: 'Idempotency-Key' }],
      });
      expect(await t.prisma.appointment.count()).toBe(0);
    });
  });

  it('says where the booking came from by who is signed in, whatever the request claims', async () => {
    const claimed = w.booking('09:00', { source: 'portal' });
    const atTheDesk = await book(w.as.front_desk, claimed).expect(201);
    expect(atTheDesk.body.source).toBe('staff');
    const byPhysician = await book(w.as.physician, w.booking('10:00', { source: 'waitlist' }));
    expect(byPhysician.body.source).toBe('staff');

    const rows = await t.prisma.appointment.findMany({ select: { source: true } });
    expect(rows).toEqual([{ source: 'staff' }, { source: 'staff' }]);
  });

  describe('who may book for whom', () => {
    it('lets a patient book for themselves, and only a type that is bookable online', async () => {
      const own = await book(w.as.patient, w.booking('09:00')).expect(201);
      expect(own.body.patient.id).toBe(w.patient.id);
      expect(own.body.source).toBe('portal');

      const inPerson = await t.make.appointmentType(w.group, { patientBookable: false });
      const refused = await book(w.as.patient, w.booking('10:00', { typeId: inPerson.id }));
      expect(refused.status).toBe(422);
      expect(refused.body.code).toBe('not-bookable-online');
      await book(w.as.front_desk, w.booking('10:00', { typeId: inPerson.id })).expect(201);
    });

    it('refuses a patient who books for somebody else, and keeps the attempt on record', async () => {
      const other = await t.make.patient(w.group, [w.north]);
      const response = await book(asThePatient(other), w.booking('09:00'));

      expect(response.status).toBe(403);
      expect(await t.prisma.appointment.count()).toBe(0);
      expect(await audits('appointment:book')).toMatchObject([
        { outcome: 'denied', patientId: w.patient.id },
      ]);
    });

    it('refuses staff of another clinic, also when they reach the patient through their own', async () => {
      const southDesk = await w.southDesk();
      const unreachable = await book(southDesk, w.booking('09:00'));
      expect(unreachable.status).toBe(403);

      const shared = await t.make.patient(w.group, [w.north, w.south]);
      const response = await book(southDesk, w.booking('09:00', { patientId: shared.id }));
      expect(response.status).toBe(403);
      expect(await t.prisma.appointment.count()).toBe(0);
      expect(await audits('appointment:book')).toMatchObject([
        { outcome: 'denied', patientId: w.patient.id },
        { outcome: 'denied', patientId: shared.id, clinicId: w.north.id },
      ]);
    });

    it('answers 404 for a patient of another clinic group', async () => {
      const theirs = await bookingWorld(t);
      const response = await book(
        w.as.front_desk,
        w.booking('09:00', { patientId: theirs.patient.id }),
      );
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('patient-not-found');
    });

    it('books only where the patient is registered, and only for an active record', async () => {
      // This desk reaches the patient through the south clinic, where alone they are registered.
      const elsewhere = await t.make.patient(w.group, [w.south]);
      const roles = [
        { clinic: w.north, role: 'front_desk' as const },
        { clinic: w.south, role: 'front_desk' as const },
      ];
      const desk = asStaff(await t.make.staff(w.group, roles), ...roles);
      const notHere = await book(desk, w.booking('09:00', { patientId: elsewhere.id }));
      expect(notHere.status).toBe(422);
      expect(notHere.body.code).toBe('patient-not-at-clinic');

      await t.prisma.patient.update({ where: { id: w.patient.id }, data: { status: 'inactive' } });
      const inactive = await book(w.as.front_desk, w.booking('09:00'));
      expect(inactive.status).toBe(422);
      expect(inactive.body.code).toBe('patient-not-active');
    });

    it('answers 404 for an unknown provider or appointment type', async () => {
      const unknown = '0197a5b0-0000-7000-8000-00000000000a';
      const provider = await book(w.as.front_desk, w.booking('09:00', { providerId: unknown }));
      expect(provider.body.code).toBe('provider-not-found');
      const type = await book(w.as.front_desk, w.booking('09:00', { typeId: unknown }));
      expect(type.body.code).toBe('appointment-type-not-found');
    });
  });

  describe('cancelling', () => {
    it('keeps the row and the reason, publishes an event and gives the slot back', async () => {
      const { body: booked } = await book(w.as.front_desk, w.booking('09:00')).expect(201);
      const { body } = await cancel(w.as.nurse, booked.id, 1).expect(200);

      expect(body).toMatchObject({
        id: booked.id,
        status: 'cancelled',
        cancelledReason: 'Feeling better',
        version: 2,
      });
      expect((await events()).map((event) => event.type)).toEqual([
        'appointment.booked',
        'appointment.cancelled',
      ]);
      expect(await audits('appointment:cancel')).toMatchObject([
        { resourceId: booked.id, patientId: w.patient.id, clinicId: w.north.id },
      ]);
      expect((await freeTimes())[0]).toBe('09:00');
      await book(w.as.front_desk, w.booking('09:00')).expect(201);
    });

    it('lets the patient cancel their own appointment, and nobody else’s', async () => {
      const { body: booked } = await book(w.as.front_desk, w.booking('09:00')).expect(201);
      const stranger = asThePatient(await t.make.patient(w.group, [w.north]));
      await cancel(stranger, booked.id, 1).expect(403);
      await cancel(w.as.patient, booked.id, 1).expect(200);
    });

    it('refuses an old version, and an appointment that is already cancelled', async () => {
      const { body: booked } = await book(w.as.front_desk, w.booking('09:00')).expect(201);
      await as(w.as.front_desk).post(`${APPOINTMENTS}/${booked.id}/confirm`).expect(200);

      const stale = await cancel(w.as.front_desk, booked.id, 1);
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('version-conflict');

      await cancel(w.as.front_desk, booked.id, 2).expect(200);
      const twice = await cancel(w.as.front_desk, booked.id, 3);
      expect(twice.status).toBe(409);
      expect(twice.body.code).toBe('invalid-transition');
    });

    it('answers 404 for an appointment of another clinic group', async () => {
      const theirs = await bookingWorld(t);
      const { body: booked } = await book(theirs.as.front_desk, theirs.booking('09:00')).expect(
        201,
      );
      const response = await cancel(w.as.front_desk, booked.id, 1);
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('appointment-not-found');
    });
  });

  describe('fifty requests at once for one slot', () => {
    // Each request runs its own transaction on its own database connection, so they meet at
    // the provider's row lock and nowhere earlier.
    async function rush(capacity: number) {
      await t.prisma.providerAvailability.updateMany({ data: { capacity } });
      caller = w.as.front_desk;
      const answers = await Promise.all(
        Array.from({ length: 50 }, () =>
          t.http().post(APPOINTMENTS).set('Idempotency-Key', randomUUID()).send(w.booking('09:00')),
        ),
      );
      const outcomes = answers.map(({ status, body }) => (status === 201 ? 'booked' : body.code));

      expect(outcomes.filter((outcome) => outcome === 'booked')).toHaveLength(capacity);
      expect(outcomes.filter((outcome) => outcome === 'slot-taken')).toHaveLength(50 - capacity);
      expect(await t.prisma.appointment.count({ where: { status: 'booked' } })).toBe(capacity);
      expect(await events()).toHaveLength(capacity);
      expect(await audits('appointment:book')).toHaveLength(capacity);
    }

    it('books it once when it takes one patient', () => rush(1));
    it('books it four times when it takes four', () => rush(4));
  });

  describe('reserveSlot', () => {
    const request = () => ({
      providerId: w.provider.id,
      clinicId: w.north.id,
      startsAt: new Date(w.at('09:00')),
      endsAt: new Date(w.at('09:20')),
    });
    // Another domain fills a slot with its own source. Nothing calls itself `moved`.
    const who = () => ({ patientId: w.patient.id, typeId: w.type.id, source: 'waitlist' as const });

    it('refuses to work outside a transaction, where its lock would not last', async () => {
      const ctx = w.as.front_desk;
      const db = t.app.get(Database);
      await expect(
        t.app.get(SlotReservations).reserveSlot(ctx, db.for(ctx), request()),
      ).rejects.toThrow(/needs the transaction/);
    });

    it('hands out a slot that is filled once, and only in its own transaction', async () => {
      const ctx = w.as.front_desk;
      const db = t.app.get(Database);
      const slots = t.app.get(SlotReservations);

      const kept = await db.transaction(ctx, async (tx) => {
        const slot = await slots.reserveSlot(ctx, tx, request());
        await slots.fill(ctx, tx, slot, who());
        await expect(slots.fill(ctx, tx, slot, who())).rejects.toThrow(/already filled/);
        return slot;
      });
      await expect(db.transaction(ctx, (tx) => slots.fill(ctx, tx, kept, who()))).rejects.toThrow(
        /not reserved in this transaction/,
      );
      const forged = { ...request() } as unknown as ReservedSlot;
      await expect(db.transaction(ctx, (tx) => slots.fill(ctx, tx, forged, who()))).rejects.toThrow(
        /not reserved in this transaction/,
      );
      const rows = await t.prisma.appointment.findMany({ select: { source: true } });
      expect(rows).toEqual([{ source: 'waitlist' }]);
    });
  });
});
