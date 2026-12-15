import { addDays } from '@wardline/time';
import { startApp, type TenantContext, type TestApp } from '../app';
import {
  APPOINTMENTS,
  asThePatient,
  bookingWorld,
  CHICAGO,
  type BookingWorld,
} from './booking-world';
import { asStaff } from './world';

describe('reading appointments', () => {
  let t: TestApp;
  let w: BookingWorld;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  /** Written straight to the table: these tests are about what is shown, not about booking. */
  const appointment = (time: string, more: object = {}, of: object = {}) =>
    t.make.appointment(
      { patient: w.patient, clinic: w.north, provider: w.provider, type: w.type, ...of },
      { startsAt: new Date(w.at(time)), ...more },
    );
  const day = (query: Record<string, string> = {}) =>
    `${APPOINTMENTS}?${new URLSearchParams({ clinicId: w.north.id, from: w.monday, to: w.monday, ...query })}`;
  const reads = () =>
    t.prisma.auditEvent.findMany({ where: { action: 'appointment:read' }, orderBy: { id: 'asc' } });
  const idsOf = (body: { items: { id: string }[] }) => body.items.map((item) => item.id);

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await bookingWorld(t);
  });

  describe('a clinic’s schedule', () => {
    it('lists the day in order, with the patient’s name and record number and no reasons', async () => {
      const later = await appointment('11:00');
      const cancelled = await appointment('09:00', { status: 'cancelled' });
      const { body } = await as(w.as.nurse).get(day()).expect(200);

      expect(body.timeZone).toBe(CHICAGO);
      expect(body.items).toEqual([
        {
          id: cancelled.id,
          clinicId: w.north.id,
          timeZone: CHICAGO,
          providerId: w.provider.id,
          type: { id: w.type.id, name: 'Check-up', minutes: 20 },
          patient: { id: w.patient.id, name: 'Nora Quist', recordNumber: w.patient.recordNumber },
          startsAt: w.at('09:00'),
          endsAt: w.at('09:20'),
          localDate: w.monday,
          localTime: '09:00',
          status: 'cancelled',
          source: 'staff',
          version: 1,
        },
        expect.objectContaining({ id: later.id, localTime: '11:00', status: 'booked' }),
      ]);
    });

    it('keeps to the clinic, to its own days and to the provider that is asked for', async () => {
      const nurse = await w.secondProvider();
      const monday = await appointment('09:00');
      const withNurse = await appointment('09:00', {}, { provider: nurse });
      const lateEvening = await appointment('23:40');
      const tuesday = await appointment('00:10', {
        startsAt: new Date(w.at('00:10', addDays(w.monday, 1))),
      });
      await appointment('09:00', {}, { clinic: w.south });

      const one = await as(w.as.front_desk).get(day()).expect(200);
      expect(idsOf(one.body)).toEqual([monday.id, withNurse.id, lateEvening.id]);
      const two = await as(w.as.front_desk)
        .get(day({ to: addDays(w.monday, 1) }))
        .expect(200);
      expect(idsOf(two.body)).toEqual([monday.id, withNurse.id, lateEvening.id, tuesday.id]);
      const filtered = await as(w.as.front_desk)
        .get(day({ providerId: nurse.id }))
        .expect(200);
      expect(idsOf(filtered.body)).toEqual([withNurse.id]);
    });

    it('keeps to one source when asked, and to the clinic and the day as before', async () => {
      const atTheDesk = await appointment('09:00');
      const online = await appointment('10:00', { source: 'portal' });
      const offered = await appointment('11:00', { source: 'waitlist' });
      const moved = await appointment('12:00', { rescheduledFromId: atTheDesk.id });
      await appointment('09:00', { source: 'portal' }, { clinic: w.south });
      await appointment('09:00', {
        source: 'portal',
        startsAt: new Date(w.at('09:00', addDays(w.monday, 1))),
      });

      const from = async (source: string) =>
        idsOf((await as(w.as.front_desk).get(day({ source })).expect(200)).body);
      expect(await from('staff')).toEqual([atTheDesk.id]);
      expect(await from('portal')).toEqual([online.id]);
      expect(await from('waitlist')).toEqual([offered.id]);
      expect(await from('moved')).toEqual([moved.id]);
      const all = await as(w.as.front_desk).get(day()).expect(200);
      expect(all.body.items.map((item: { source: string }) => item.source)).toEqual([
        'staff',
        'portal',
        'waitlist',
        'moved',
      ]);
    });

    it('refuses a source it does not know', async () => {
      const response = await as(w.as.front_desk).get(day({ source: 'phone' }));
      expect(response.status).toBe(400);
    });

    it('writes one audit entry for the list, with the patients on it', async () => {
      const second = await t.make.patient(w.group, [w.north]);
      await appointment('09:00');
      await appointment('10:00');
      await appointment('11:00', {}, { patient: second });
      await as(w.as.billing).get(day()).expect(200);

      const [entry, ...more] = await reads();
      expect(more).toEqual([]);
      expect(entry).toMatchObject({
        outcome: 'allowed',
        resourceType: 'patient',
        clinicId: w.north.id,
        actorAccountId: w.staff.billing.account.id,
      });
      expect([...(entry?.resourceIds ?? [])].sort()).toEqual([w.patient.id, second.id].sort());
    });

    it('is not for patients, nor for staff of another clinic or another clinic group', async () => {
      await appointment('09:00');
      const theirs = await bookingWorld(t);
      for (const ctx of [w.as.patient, await w.southDesk(), theirs.as.front_desk]) {
        const response = await as(ctx).get(day());
        expect(response.status).toBe(403);
        expect(response.body.items).toBeUndefined();
      }
      expect(await reads()).toMatchObject([
        { outcome: 'denied' },
        { outcome: 'denied' },
        { outcome: 'denied' },
      ]);
    });

    it('asks for at most seven days', async () => {
      const response = await as(w.as.front_desk).get(day({ to: addDays(w.monday, 7) }));
      expect(response.status).toBe(400);
    });
  });

  describe('one appointment', () => {
    it('shows the reason for a cancellation and what it replaced, and records the read', async () => {
      const old = await appointment('09:00', { status: 'cancelled', cancelledReason: 'Moved' });
      const moved = await appointment('10:00', { rescheduledFromId: old.id });

      const first = await as(w.as.front_desk).get(`${APPOINTMENTS}/${old.id}`).expect(200);
      expect(first.body).toMatchObject({ cancelledReason: 'Moved', rescheduledFromId: null });
      const second = await as(w.as.patient).get(`${APPOINTMENTS}/${moved.id}`).expect(200);
      expect(second.body).toMatchObject({
        id: moved.id,
        rescheduledFromId: old.id,
        cancelledReason: null,
        patient: { name: 'Nora Quist' },
        timeZone: CHICAGO,
      });
      expect(await reads()).toMatchObject([
        { resourceType: 'appointment', resourceId: old.id, patientId: w.patient.id },
        { resourceType: 'appointment', resourceId: moved.id, actorKind: 'patient' },
      ]);
    });

    it('is hidden from another patient, another clinic’s staff and another clinic group', async () => {
      const { id } = await appointment('09:00');
      const stranger = asThePatient(await t.make.patient(w.group, [w.north]));
      await as(stranger).get(`${APPOINTMENTS}/${id}`).expect(403);
      await as(await w.southDesk())
        .get(`${APPOINTMENTS}/${id}`)
        .expect(403);
      const theirs = await bookingWorld(t);
      const response = await as(theirs.as.front_desk).get(`${APPOINTMENTS}/${id}`);
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('appointment-not-found');
    });
  });

  describe('a patient’s appointments', () => {
    const list = (patientId = w.patient.id, query = '') =>
      `/api/v1/patients/${patientId}/appointments${query}`;

    it('come newest first, in pages', async () => {
      const first = await appointment('09:00');
      const second = await appointment('10:00', { status: 'cancelled' });
      const third = await appointment('11:00');

      const page = await as(w.as.front_desk).get(list(w.patient.id, '?limit=2')).expect(200);
      expect(idsOf(page.body)).toEqual([third.id, second.id]);
      expect(page.body.items[1]).toMatchObject({
        status: 'cancelled',
        cancelledReason: 'Cancelled in a test',
      });
      expect(page.body.nextCursor).toEqual(expect.any(String));

      const rest = await as(w.as.front_desk)
        .get(list(w.patient.id, `?limit=2&cursor=${page.body.nextCursor}`))
        .expect(200);
      expect(idsOf(rest.body)).toEqual([first.id]);
      expect(rest.body.nextCursor).toBeNull();
    });

    it('keeps its place when two appointments start at the same moment', async () => {
      const nurse = await w.secondProvider();
      const a = await appointment('09:00');
      const b = await appointment('09:00', {}, { provider: nurse });
      const [newer, older] = a.id > b.id ? [a, b] : [b, a];

      const page = await as(w.as.front_desk).get(list(w.patient.id, '?limit=1')).expect(200);
      expect(idsOf(page.body)).toEqual([newer.id]);
      const rest = await as(w.as.front_desk)
        .get(list(w.patient.id, `?limit=1&cursor=${page.body.nextCursor}`))
        .expect(200);
      expect(idsOf(rest.body)).toEqual([older.id]);
    });

    it('refuses a cursor it did not hand out', async () => {
      const response = await as(w.as.front_desk).get(list(w.patient.id, '?cursor=abc'));
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('invalid-cursor');
    });

    it('shows staff the clinics where they work, and the patient everything', async () => {
      const everywhere = await t.make.patient(w.group, [w.north, w.south]);
      const north = await appointment('09:00', {}, { patient: everywhere });
      const south = await appointment('10:00', {}, { patient: everywhere, clinic: w.south });

      const desk = await as(w.as.front_desk).get(list(everywhere.id)).expect(200);
      expect(idsOf(desk.body)).toEqual([north.id]);
      const roles = [
        { clinic: w.north, role: 'nurse' as const },
        { clinic: w.south, role: 'billing' as const },
      ];
      const both = asStaff(await t.make.staff(w.group, roles), ...roles);
      expect(idsOf((await as(both).get(list(everywhere.id)).expect(200)).body)).toEqual([
        south.id,
        north.id,
      ]);
      const own = await as(asThePatient(everywhere)).get(list(everywhere.id)).expect(200);
      expect(idsOf(own.body)).toEqual([south.id, north.id]);
      expect(own.body.items[0].timeZone).toBe('America/Denver');
    });

    it('records the read with the patient and the appointments shown', async () => {
      const shown = await appointment('09:00');
      await as(w.as.physician).get(list()).expect(200);
      expect(await reads()).toMatchObject([
        {
          resourceType: 'appointment',
          patientId: w.patient.id,
          resourceIds: [shown.id],
          actorAccountId: w.staff.physician.account.id,
        },
      ]);
    });

    it('is hidden from other patients, other clinics and other clinic groups', async () => {
      await appointment('09:00');
      const stranger = asThePatient(await t.make.patient(w.group, [w.north]));
      await as(stranger).get(list()).expect(403);
      await as(await w.southDesk())
        .get(list())
        .expect(403);
      const theirs = await bookingWorld(t);
      const response = await as(theirs.as.front_desk).get(list());
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('patient-not-found');
    });
  });

  describe('a new exception', () => {
    it('lists the appointments it leaves standing, and records that they were shown', async () => {
      const inside = await appointment('09:00', { status: 'confirmed' });
      await appointment('09:40', { status: 'cancelled' });
      await appointment('13:00');
      const { body } = await as(w.as.clinic_admin)
        .post(`/api/v1/providers/${w.provider.id}/exceptions`)
        .send({
          clinicId: w.north.id,
          startsAt: w.at('08:00'),
          endsAt: w.at('12:00'),
          reason: 'Training',
        })
        .expect(201);

      expect(body.appointments).toMatchObject([
        { id: inside.id, status: 'confirmed', patient: { name: 'Nora Quist' } },
      ]);
      expect(await t.prisma.appointment.count({ where: { status: 'confirmed' } })).toBe(1);
      expect(await reads()).toMatchObject([
        { resourceType: 'patient', resourceIds: [w.patient.id], clinicId: w.north.id },
      ]);
    });
  });
});
