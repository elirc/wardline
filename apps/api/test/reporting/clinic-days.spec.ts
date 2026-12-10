import { toInstant } from '@wardline/time';
import { ClinicDaysJob } from '../../src/modules/reporting';
import { SlotsService } from '../../src/modules/scheduling';
import { systemContext } from '../../src/platform/context';
import { startApp, type TenantContext, type TestApp } from '../app';
import { asStaff, clinicGroup, type World } from '../scheduling/world';

const CHICAGO = 'America/Chicago';
const DENVER = 'America/Denver';
const REPORT = '/api/v1/reports/clinic-days';
// Tuesday 13 October 2026, 10:00 in Chicago. The job then builds 8 September to 12 October,
// which has the Mondays 5 and 12 October in it.
const NOW = new Date('2026-10-13T15:00:00Z');
const MONDAY = '2026-10-05';
const NEXT_MONDAY = '2026-10-12';

type Made = TestApp['make'];
type Patient = Awaited<ReturnType<Made['patient']>>;
type AppointmentType = Awaited<ReturnType<Made['appointmentType']>>;
type Provider = World['provider'];

describe('the clinic day report', () => {
  let t: TestApp;
  let job: ClinicDaysJob;
  let w: World;
  let patient: Patient;
  let type: AppointmentType;
  let caller: TenantContext | null = null;

  const at = (time: string, date = MONDAY, zone = CHICAGO) => toInstant(date, time, zone)!;
  /** Written straight to the table, in whatever status the test needs. */
  const appointment = (time: string, more: object = {}, of: object = {}) =>
    t.make.appointment(
      { patient, clinic: w.north, provider: w.provider, type, ...of },
      { startsAt: at(time), ...more },
    );
  const away = (
    provider: Provider,
    clinic: { id: string },
    startsAt: Date,
    endsAt: Date,
    allClinics = false,
  ) =>
    t.prisma.availabilityException.create({
      data: {
        clinicGroupId: w.group.id,
        providerId: provider.id,
        clinicId: clinic.id,
        allClinics,
        startsAt,
        endsAt,
        reason: 'Away',
      },
    });
  const rows = () =>
    t.prisma.reportClinicDay.findMany({ orderBy: [{ clinicId: 'asc' }, { localDate: 'asc' }] });
  const read = (ctx: TenantContext, clinic: { id: string }, range: object = {}) => {
    caller = ctx;
    const query = { clinicId: clinic.id, from: MONDAY, to: MONDAY, ...range };
    return t.http().get(`${REPORT}?${new URLSearchParams(query)}`);
  };
  /** One day of a clinic, as its admin reads it. */
  const dayOf = async (clinic: { id: string }, date = MONDAY) => {
    const admin = await t.make.staff(w.group, [{ clinic, role: 'clinic_admin' }]);
    const ctx = asStaff(admin, { clinic, role: 'clinic_admin' });
    const { body } = await read(ctx, clinic, { from: date, to: date }).expect(200);
    expect(body.items).toHaveLength(1);
    return body.items[0];
  };

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
    job = t.app.get(ClinicDaysJob);
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await clinicGroup(t.make);
    patient = await t.make.patient(w.group, [w.north, w.south]);
    type = await t.make.appointmentType(w.group, { minutes: 20 });
    // Dr Abara works at the north clinic on Mondays from 09:00 to 17:00.
    await t.make.availability(w.provider, w.north, { weekday: 1 });
  });

  describe('the nightly job', () => {
    it('builds 35 days for every clinic, with utilisation and a no-show rate without cancellations', async () => {
      await appointment('09:00', { status: 'completed' });
      await appointment('09:20', { status: 'no_show' });
      await appointment('09:40');
      await appointment('10:00', { status: 'cancelled' });

      expect(await job.rebuild(NOW)).toBe(70);

      const built = await rows();
      expect(built).toHaveLength(70);
      const dates = built.map((row) => row.localDate.toISOString().slice(0, 10));
      expect([dates[0], dates[34]]).toEqual(['2026-09-08', '2026-10-12']);
      expect(await dayOf(w.north)).toEqual({
        localDate: MONDAY,
        availableMinutes: 480,
        bookedMinutes: 60,
        utilisation: 0.125,
        appointments: 3,
        attended: 1,
        completed: 1,
        noShows: 1,
        // The one that is still booked has no outcome, so the rate is one of two.
        open: 1,
        cancelled: 1,
        noShowRate: 0.5,
      });
    });

    it('gives a clinic without hours days of zero, and no rate to divide by', async () => {
      await job.rebuild(NOW);

      expect(await dayOf(w.south)).toEqual({
        localDate: MONDAY,
        availableMinutes: 0,
        bookedMinutes: 0,
        utilisation: null,
        appointments: 0,
        attended: 0,
        completed: 0,
        noShows: 0,
        open: 0,
        cancelled: 0,
        noShowRate: null,
      });
    });

    it('leaves the same rows when it runs twice', async () => {
      await appointment('09:00', { status: 'completed' });
      await job.rebuild(NOW);
      const first = await rows();

      expect(await job.rebuild(NOW)).toBe(0);
      expect(await rows()).toEqual(first);
    });

    it('leaves one row for each day when two workers run it at once', async () => {
      await appointment('09:00', { status: 'no_show' });
      const theirs = await clinicGroup(t.make);

      const changed = await Promise.all([job.rebuild(NOW), job.rebuild(NOW), job.rebuild(NOW)]);

      // Whichever came first wrote every row, and the others found nothing to change.
      expect(changed.reduce((sum, count) => sum + count, 0)).toBe(140);
      const built = await rows();
      expect(built).toHaveLength(140);
      expect(built.filter((row) => row.clinicGroupId === theirs.group.id)).toHaveLength(70);
      expect(built.filter((row) => row.noShowCount > 0)).toMatchObject([
        { clinicId: w.north.id, noShowCount: 1, appointmentCount: 1 },
      ]);
    });

    it('takes in what changed since the last run, and leaves days before the 35 as they were', async () => {
      const { id } = await appointment('09:00');
      const old = await t.prisma.reportClinicDay.create({
        data: {
          clinicGroupId: w.group.id,
          clinicId: w.north.id,
          localDate: new Date('2026-09-07'),
          availableMinutes: 480,
          bookedMinutes: 240,
          appointmentCount: 12,
          openCount: 0,
          completedCount: 11,
          cancelledCount: 2,
          noShowCount: 1,
        },
      });
      await job.rebuild(NOW);

      await t.prisma.appointment.update({ where: { id }, data: { status: 'no_show' } });
      expect(await job.rebuild(NOW)).toBe(1);

      expect(await dayOf(w.north)).toMatchObject({ noShows: 1, open: 0, noShowRate: 1 });
      expect(await t.prisma.reportClinicDay.findUnique({ where: { id: old.id } })).toEqual(old);
      // A day later the window has moved on, and 8 September is no longer touched.
      expect(await job.rebuild(new Date(NOW.getTime() + 86_400_000))).toBe(2);
      expect(await rows()).toHaveLength(73);
    });

    it('leaves appointments that nobody closed out of the rate, and says how many there are', async () => {
      await appointment('09:00', { status: 'no_show' });
      await appointment('09:20', { status: 'checked_in' });
      await appointment('09:40', { status: 'completed' });
      await appointment('10:00', { status: 'completed' });
      const left = [
        await appointment('10:20'),
        await appointment('10:40', { status: 'confirmed' }),
      ];
      await job.rebuild(NOW);

      expect(await dayOf(w.north)).toMatchObject({
        appointments: 6,
        attended: 3,
        completed: 2,
        noShows: 1,
        open: 2,
        noShowRate: 0.25,
      });

      // The desk catches up a day later, and the next run settles the rate.
      await t.prisma.appointment.updateMany({
        where: { id: { in: left.map(({ id }) => id) } },
        data: { status: 'no_show' },
      });
      await job.rebuild(NOW);
      expect(await dayOf(w.north)).toMatchObject({ noShows: 3, open: 0, noShowRate: 0.5 });
    });

    it('reaches further back than 35 days when it is told how many', async () => {
      await appointment('09:00', { startsAt: at('09:00', '2026-07-06'), status: 'completed' });

      expect(await job.rebuild(NOW)).toBe(70);
      expect(await job.rebuild(NOW, 100)).toBe(130);
      expect(await job.rebuild(NOW, 100)).toBe(0);

      expect(await rows()).toHaveLength(200);
      expect(await dayOf(w.north, '2026-07-06')).toMatchObject({
        availableMinutes: 480,
        completed: 1,
      });
    });

    it('counts a moved appointment where it went, and not as a cancellation', async () => {
      const from = await appointment('09:00', { status: 'cancelled' });
      await appointment('10:00', {
        startsAt: at('10:00', NEXT_MONDAY),
        rescheduledFromId: from.id,
      });
      await job.rebuild(NOW);

      expect(await dayOf(w.north)).toMatchObject({
        appointments: 0,
        cancelled: 0,
        bookedMinutes: 0,
      });
      expect(await dayOf(w.north, NEXT_MONDAY)).toMatchObject({
        appointments: 1,
        cancelled: 0,
        bookedMinutes: 20,
      });
    });

    it('keeps a provider who works at two clinics apart, and an exception to the clinics it is for', async () => {
      await t.prisma.staffAssignment.create({
        data: {
          clinicGroupId: w.group.id,
          staffMemberId: w.staff.physician.staffMember.id,
          clinicId: w.south.id,
          role: 'physician',
          startsOn: new Date('2026-01-01'),
        },
      });
      await t.make.availability(w.provider, w.south, { weekday: 1, capacity: 4 });
      await appointment('09:00', { status: 'completed' });
      await appointment('13:00', { startsAt: at('13:00', MONDAY, DENVER) }, { clinic: w.south });
      // Away from the south clinic only in its morning, and from every clinic for an hour
      // that is 15:00 in Chicago and 14:00 in Denver.
      await away(w.provider, w.south, at('09:00', MONDAY, DENVER), at('12:00', MONDAY, DENVER));
      await away(w.provider, w.south, at('15:00'), at('16:00'), true);
      await job.rebuild(NOW);

      expect(await dayOf(w.north)).toMatchObject({
        availableMinutes: 480 - 60,
        bookedMinutes: 20,
        completed: 1,
        appointments: 1,
      });
      expect(await dayOf(w.south)).toMatchObject({
        availableMinutes: 4 * (480 - 180 - 60),
        bookedMinutes: 20,
        completed: 0,
        appointments: 1,
      });
    });

    it('counts hours only while they are valid and the provider holds a clinical role, also after they left', async () => {
      const nurse = await t.make.staff(w.group, [{ clinic: w.north, role: 'nurse' }]);
      const second = await t.make.provider(nurse.staffMember);
      await t.make.availability(second, w.north, { weekday: 1, startsLocal: '13:00' });
      // The nurse's last day was Thursday 8 October.
      await t.prisma.staffAssignment.updateMany({
        where: { staffMemberId: nurse.staffMember.id },
        data: { endsOn: new Date('2026-10-08') },
      });
      await t.prisma.staffMember.update({
        where: { id: nurse.staffMember.id },
        data: { status: 'left' },
      });
      // Dr Abara's Monday hours end with 5 October.
      await t.prisma.providerAvailability.updateMany({
        where: { providerId: w.provider.id },
        data: { validTo: new Date(MONDAY) },
      });
      await job.rebuild(NOW);

      expect(await dayOf(w.north)).toMatchObject({ availableMinutes: 480 + 240 });
      expect(await dayOf(w.north, NEXT_MONDAY)).toMatchObject({ availableMinutes: 0 });
    });
  });

  // The report works out available minutes by the rules of slot search, and may not share
  // its code. These tests are where the two meet: change a rule on one side only, and they fail.
  describe('available minutes, beside what slot search offers', () => {
    /** The minutes of every place that slot search offers on a date, in five-minute slots. */
    const offered = async (clinic: { id: string }, date: string) => {
      const five = await t.make.appointmentType(w.group, { minutes: 5 });
      const { items } = await t.app
        .get(SlotsService)
        .search(
          systemContext(w.group.id, 'test'),
          { clinicId: clinic.id, typeId: five.id, from: date, to: date },
          new Date('2026-01-01T00:00:00Z'),
        );
      return items.reduce((minutes, slot) => minutes + 5 * slot.placesLeft, 0);
    };

    it('are the same on a plain day', async () => {
      await job.rebuild(NOW);

      expect((await dayOf(w.north)).availableMinutes).toBe(480);
      expect(await offered(w.north, MONDAY)).toBe(480);
    });

    it('are the same with exceptions, several places and a provider at two clinics', async () => {
      await t.prisma.staffAssignment.create({
        data: {
          clinicGroupId: w.group.id,
          staffMemberId: w.staff.physician.staffMember.id,
          clinicId: w.south.id,
          role: 'physician',
          startsOn: new Date('2026-01-01'),
        },
      });
      await t.make.availability(w.provider, w.south, { weekday: 1, capacity: 4 });
      await away(w.provider, w.south, at('09:00', MONDAY, DENVER), at('12:00', MONDAY, DENVER));
      await away(w.provider, w.north, at('15:00'), at('16:00'), true);
      await away(w.provider, w.north, at('15:30'), at('16:30'));
      await job.rebuild(NOW);

      const north = (await dayOf(w.north)).availableMinutes;
      const south = (await dayOf(w.south)).availableMinutes;
      expect([north, south]).toEqual([480 - 90, 4 * (480 - 180 - 60)]);
      expect([await offered(w.north, MONDAY), await offered(w.south, MONDAY)]).toEqual([
        north,
        south,
      ]);
    });

    it.each([
      ['skip an hour', '2026-03-08', '2026-03-10', 120],
      ['repeat an hour', '2026-11-01', '2026-11-03', 180],
    ])('are the same on the day the clocks %s', async (_, sunday, later, minutes) => {
      await t.make.availability(w.provider, w.north, {
        weekday: 7,
        startsLocal: '01:00',
        endsLocal: '04:00',
      });
      await job.rebuild(at('12:00', later));

      expect((await dayOf(w.north, sunday)).availableMinutes).toBe(minutes);
      expect(await offered(w.north, sunday)).toBe(minutes);
    });
  });

  describe('reading it', () => {
    it('lists the days that were built in the range, with totals worked out from the sums', async () => {
      await appointment('09:00', { status: 'no_show' });
      await appointment('09:00', { startsAt: at('09:00', NEXT_MONDAY), status: 'completed' });
      await appointment('09:20', { startsAt: at('09:20', NEXT_MONDAY), status: 'completed' });
      await appointment('09:40', { startsAt: at('09:40', NEXT_MONDAY), status: 'completed' });
      await job.rebuild(NOW);

      const range = { from: '2026-10-04', to: '2026-10-20' };
      const { body } = await read(w.as.clinic_admin, w.north, range).expect(200);

      // Seventeen days were asked for, and nine of them are in the report.
      expect(body).toMatchObject({ clinicId: w.north.id, timeZone: CHICAGO, days: 9 });
      // Nothing is built for today or for days to come.
      expect(body.items.map((item: { localDate: string }) => item.localDate)).toEqual([
        '2026-10-04',
        '2026-10-05',
        '2026-10-06',
        '2026-10-07',
        '2026-10-08',
        '2026-10-09',
        '2026-10-10',
        '2026-10-11',
        '2026-10-12',
      ]);
      expect(body.totals).toEqual({
        availableMinutes: 960,
        bookedMinutes: 80,
        utilisation: 0.0833,
        appointments: 4,
        attended: 3,
        completed: 3,
        noShows: 1,
        open: 0,
        cancelled: 0,
        noShowRate: 0.25,
      });
    });

    it('answers with no days and empty totals before the job has run', async () => {
      const { body } = await read(w.as.clinic_admin, w.north).expect(200);

      expect(body).toMatchObject({ days: 0, items: [] });
      expect(body.totals).toMatchObject({
        availableMinutes: 0,
        utilisation: null,
        noShowRate: null,
      });
    });

    it('is for the admins of that clinic only, and a refusal is recorded', async () => {
      const theirs = await clinicGroup(t.make);
      await job.rebuild(NOW);
      const southAdmin = await t.make.staff(w.group, [{ clinic: w.south, role: 'clinic_admin' }]);
      const others = [
        asStaff(southAdmin, { clinic: w.south, role: 'clinic_admin' }),
        theirs.as.clinic_admin,
        w.as.physician,
        w.as.billing,
        w.as.system_admin,
        w.as.patient,
      ];

      for (const ctx of others) {
        const response = await read(ctx, w.north);
        expect(response.status).toBe(403);
        expect(response.body.items).toBeUndefined();
      }
      await read(w.as.clinic_admin, w.north).expect(200);

      // The two admins got past the guard, and the service turned them away at the clinic.
      const entries = await t.prisma.auditEvent.findMany({
        where: { action: 'report.operations:read' },
      });
      expect(entries).toHaveLength(others.length);
      expect(entries.every((entry) => entry.outcome === 'denied')).toBe(true);
      const atTheClinic = entries.filter((entry) => entry.resourceType === 'report');
      expect(atTheClinic.map((entry) => entry.clinicId)).toEqual([w.north.id, w.north.id]);
      expect(atTheClinic.map((entry) => entry.clinicGroupId).sort()).toEqual(
        [w.group.id, theirs.group.id].sort(),
      );
    });

    it('asks for a range of at most 92 days that does not end before it starts', async () => {
      const ask = (range: object) => read(w.as.clinic_admin, w.north, range);

      await ask({ from: '2026-07-01', to: '2026-09-30' }).expect(200);
      await ask({ from: '2026-07-01', to: '2026-10-01' }).expect(400);
      await ask({ from: '2026-10-05', to: '2026-10-04' }).expect(400);
      await ask({ from: 'yesterday' }).expect(400);
      caller = w.as.clinic_admin;
      await t.http().get(REPORT).expect(400);
    });
  });
});
