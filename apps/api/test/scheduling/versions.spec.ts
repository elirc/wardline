import { scheduleV2, schedule } from '@wardline/contracts';
import { addDays } from '@wardline/time';
import { startApp, type TenantContext, type TestApp } from '../app';
import { APPOINTMENTS, bookingWorld, CHICAGO, type BookingWorld } from './booking-world';

const V2 = '/api/v2/appointments';

/**
 * `GET /appointments` has two versions. These tests hold the two side by side: each shape is
 * written out in full, so a field that is added, renamed or dropped in one version fails here
 * until somebody says which version was meant. Everything else has to be the same in both.
 */
describe('the two versions of a clinic’s schedule', () => {
  let t: TestApp;
  let w: BookingWorld;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  const appointment = (time: string, more: object = {}, of: object = {}) =>
    t.make.appointment(
      { patient: w.patient, clinic: w.north, provider: w.provider, type: w.type, ...of },
      { startsAt: new Date(w.at(time)), ...more },
    );
  const day = (path: string, query: Record<string, string> = {}) =>
    `${path}?${new URLSearchParams({ clinicId: w.north.id, from: w.monday, to: w.monday, ...query })}`;
  /** What the audit log keeps of a read, without what differs from one request to the next. */
  const reads = async () => {
    const entries = await t.prisma.auditEvent.findMany({
      where: { action: 'appointment:read' },
      orderBy: { id: 'asc' },
    });
    return entries.map(({ outcome, resourceType, resourceIds, clinicId, actorAccountId }) => ({
      outcome,
      resourceType,
      resourceIds: [...resourceIds].sort(),
      clinicId,
      actorAccountId,
    }));
  };
  /** The offset of the clinic on that Monday, taken from the instant and not from the code. */
  const offset = () => {
    const hours = (Date.parse(`${w.monday}T09:00:00Z`) - Date.parse(w.at('09:00'))) / 3_600_000;
    return `${hours < 0 ? '-' : '+'}${String(Math.abs(hours)).padStart(2, '0')}:00`;
  };

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await bookingWorld(t);
  });

  it('show the same appointment, each in its own shape and in nothing more', async () => {
    const { id } = await appointment('09:00', { status: 'confirmed' });
    const type = { id: w.type.id, name: 'Check-up', minutes: 20 };
    const patient = { id: w.patient.id, name: 'Nora Quist', recordNumber: w.patient.recordNumber };

    const one = await as(w.as.nurse).get(day(APPOINTMENTS)).expect(200);
    expect(one.body).toEqual({
      timeZone: CHICAGO,
      items: [
        {
          id,
          clinicId: w.north.id,
          timeZone: CHICAGO,
          providerId: w.provider.id,
          type,
          patient,
          startsAt: w.at('09:00'),
          endsAt: w.at('09:20'),
          localDate: w.monday,
          localTime: '09:00',
          status: 'confirmed',
          version: 1,
        },
      ],
    });

    const two = await as(w.as.nurse).get(day(V2)).expect(200);
    expect(two.body).toEqual({
      nextCursor: null,
      items: [
        {
          id,
          clinic: { id: w.north.id, name: w.north.name, timeZone: CHICAGO },
          provider: { id: w.provider.id, name: 'Dr Abara' },
          type,
          patient,
          startsAt: `${w.monday}T09:00:00${offset()}`,
          endsAt: `${w.monday}T09:20:00${offset()}`,
          status: 'confirmed',
          version: 1,
        },
      ],
    });
    // The same moment, written in two ways.
    expect(Date.parse(two.body.items[0].startsAt)).toBe(Date.parse(one.body.items[0].startsAt));
    // And each answer is what its contract says.
    expect(schedule.safeParse(one.body).success).toBe(true);
    expect(scheduleV2.safeParse(two.body).success).toBe(true);
    expect(schedule.safeParse(two.body).success).toBe(false);
    expect(scheduleV2.safeParse(one.body).success).toBe(false);
  });

  it('say on version 1 that it is deprecated and when it goes, and on version 2 nothing', async () => {
    // A good answer, a refused query and a refused caller. One at a time: `as` sets the caller.
    const answers = async (path: string) => [
      await as(w.as.nurse).get(day(path)),
      await as(w.as.nurse).get(day(path, { to: addDays(w.monday, 7) })),
      await as(w.as.patient).get(day(path)),
    ];
    const old = await answers(APPOINTMENTS);
    expect(old.map(({ status }) => status)).toEqual([200, 400, 403]);
    for (const { headers } of old) {
      // RFC 9745: a structured-field date. RFC 8594: an HTTP date. 15 December and 31 March.
      expect(headers.deprecation).toBe('@1797292800');
      expect(headers.sunset).toBe('Wed, 31 Mar 2027 23:59:59 GMT');
    }

    const current = await answers(V2);
    expect(current.map(({ status }) => status)).toEqual([200, 400, 403]);
    for (const { headers } of current) {
      expect(headers.deprecation).toBeUndefined();
      expect(headers.sunset).toBeUndefined();
    }
  });

  it('page version 2 by start and ID, and leave version 1 whole', async () => {
    const second = await t.make.patient(w.group, [w.north]);
    const nurse = await w.secondProvider();
    const early = await appointment('09:00');
    const twins = [
      await appointment('10:00', {}, { patient: second }),
      await appointment('10:00', {}, { provider: nurse }),
    ].sort((a, b) => (a.id < b.id ? -1 : 1));
    const late = await appointment('11:00');
    const order = [early.id, twins[0]!.id, twins[1]!.id, late.id];
    const idsOf = (body: { items: { id: string }[] }) => body.items.map((item) => item.id);

    const first = await as(w.as.front_desk)
      .get(day(V2, { limit: '2' }))
      .expect(200);
    expect(idsOf(first.body)).toEqual(order.slice(0, 2));
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const rest = await as(w.as.front_desk)
      .get(day(V2, { limit: '2', cursor: first.body.nextCursor }))
      .expect(200);
    expect(idsOf(rest.body)).toEqual(order.slice(2));
    expect(rest.body.nextCursor).toBeNull();
    // One audit entry for each page, with the patients on that page and no others.
    const patientsOf = (rows: { patientId: string }[]) =>
      [...new Set(rows.map((row) => row.patientId))].sort();
    expect((await reads()).map((entry) => entry.resourceIds)).toEqual([
      patientsOf([early, twins[0]!]),
      patientsOf([twins[1]!, late]),
    ]);

    const refused = await as(w.as.front_desk).get(day(V2, { cursor: 'not-a-cursor' }));
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('invalid-cursor');

    // Version 1 never had pages. A reader that sends `limit` to it still gets the whole day.
    const whole = await as(w.as.front_desk)
      .get(day(APPOINTMENTS, { limit: '2' }))
      .expect(200);
    expect(idsOf(whole.body)).toEqual(order);
    expect(whole.body.nextCursor).toBeUndefined();
  });

  it('give the same people the same answer, and write the same to the audit log', async () => {
    await appointment('09:00');
    const theirs = await bookingWorld(t);
    const callers = [
      w.as.patient,
      await w.southDesk(),
      theirs.as.front_desk,
      w.as.billing,
      w.as.nurse,
    ];
    const asked = async (path: string) => {
      const before = (await reads()).length;
      const statuses: number[] = [];
      for (const ctx of callers) statuses.push((await as(ctx).get(day(path))).status);
      const tooLong = await as(w.as.billing).get(day(path, { to: addDays(w.monday, 7) }));
      const noClinic = await as(w.as.billing).get(path);
      return {
        statuses,
        problems: [tooLong.body.code, noClinic.body.code],
        log: (await reads()).slice(before),
      };
    };

    const one = await asked(APPOINTMENTS);
    const two = await asked(V2);

    expect(one.statuses).toEqual([403, 403, 403, 200, 200]);
    expect(one.problems).toEqual(['invalid-request', 'invalid-request']);
    expect(one.log).toHaveLength(5);
    expect(two).toEqual(one);
  });
});
