import type { TestApp } from '../app';
import { buildWorld, CALLERS, startAppWithCallers, type Caller, type World } from './world';

type Place = 'north' | 'south' | 'far';

describe('clinics', () => {
  let t: TestApp;
  let w: World;
  const as = (who: Caller) => ({ 'x-caller': w[who].key });
  const stored = (place: Place) =>
    t.prisma.clinic.findUniqueOrThrow({ where: { id: w[place].id } });

  beforeAll(async () => {
    t = await startAppWithCallers();
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await buildWorld(t);
  });

  describe('reading', () => {
    it.each(CALLERS)('shows %s the clinics of their own group, and no others', async (who) => {
      const { body } = await t.http().get('/api/v1/clinics').set(as(who)).expect(200);
      const names = body.items.map((clinic: { name: string }) => clinic.name);
      expect(names).toEqual(who.startsWith('far') ? ['Far'] : ['North', 'South']);
      expect(body.nextCursor).toBeNull();
    });

    it('asks for a sign-in', async () => {
      await t.http().get('/api/v1/clinics').expect(401);
      await t.http().get(`/api/v1/clinics/${w.north.id}`).expect(401);
    });

    it('pages through them by name', async () => {
      const first = await t.http().get('/api/v1/clinics?limit=1').set(as('nurse')).expect(200);
      expect(first.body.items).toMatchObject([{ name: 'North' }]);
      const second = await t
        .http()
        .get(`/api/v1/clinics?limit=1&cursor=${first.body.nextCursor}`)
        .set(as('nurse'))
        .expect(200);
      expect(second.body.items).toMatchObject([{ name: 'South' }]);
      expect(second.body.nextCursor).toBeNull();
    });

    it('opens one clinic, and reports one in another group as missing', async () => {
      const { body } = await t
        .http()
        .get(`/api/v1/clinics/${w.south.id}`)
        .set(as('nurse'))
        .expect(200);
      expect(body).toEqual({
        id: w.south.id,
        name: 'South',
        timeZone: 'Pacific/Auckland',
        phone: null,
        addressLine: null,
        city: null,
        region: null,
        postalCode: null,
        status: 'active',
        version: 1,
      });
      for (const who of ['nurse', 'northAdmin', 'operator'] as const) {
        const missing = await t.http().get(`/api/v1/clinics/${w.far.id}`).set(as(who)).expect(404);
        expect(missing.body.code).toBe('clinic-not-found');
      }
      await t.http().get(`/api/v1/clinics/${w.north.id}`).set(as('farAdmin')).expect(404);
    });
  });

  describe('changing', () => {
    const change = (who: Caller, place: Place, body: object) =>
      t.http().patch(`/api/v1/clinics/${w[place].id}`).set(as(who)).send(body);

    it.each<[Caller, Place, number]>([
      ['physician', 'north', 403],
      ['nurse', 'north', 403],
      ['front_desk', 'north', 403],
      ['billing', 'north', 403],
      ['patient', 'north', 403],
      ['service', 'north', 403],
      ['northAdmin', 'north', 200],
      ['northAdmin', 'south', 403],
      ['northAdmin', 'far', 404],
      ['southAdmin', 'north', 403],
      ['southAdmin', 'south', 200],
      ['bothAdmin', 'north', 200],
      ['bothAdmin', 'south', 200],
      ['operator', 'north', 200],
      ['operator', 'south', 200],
      ['operator', 'far', 404],
      ['farAdmin', 'north', 404],
      ['farAdmin', 'far', 200],
      ['farOperator', 'north', 404],
      ['farOperator', 'far', 200],
    ])('%s changing %s gets %i', async (who, place, status) => {
      await change(who, place, { version: 1, phone: '555-0142' }).expect(status);
      expect(await stored(place)).toMatchObject(
        status === 200 ? { phone: '555-0142', version: 2 } : { phone: null, version: 1 },
      );
    });

    it('answers with the clinic as it now is', async () => {
      const { body } = await change('operator', 'north', {
        version: 1,
        name: ' North Side ',
        timeZone: 'America/New_York',
        city: 'Springfield',
      }).expect(200);
      expect(body).toMatchObject({
        id: w.north.id,
        name: 'North Side',
        timeZone: 'America/New_York',
        city: 'Springfield',
        version: 2,
      });
      await change('northAdmin', 'north', { version: 2, city: null }).expect(200);
      expect(await stored('north')).toMatchObject({ city: null, version: 3 });
    });

    it('records the change, and the attempt of an admin from another clinic', async () => {
      await change('northAdmin', 'north', { version: 1, phone: '555-0142' }).expect(200);
      await change('southAdmin', 'north', { version: 2, phone: '555-0143' }).expect(403);
      const events = await t.prisma.auditEvent.findMany({ orderBy: { occurredAt: 'asc' } });
      const about = { action: 'clinic:update', resourceId: w.north.id, clinicId: w.north.id };
      expect(events).toMatchObject([
        { ...about, outcome: 'allowed', actorAccountId: w.northAdmin.account.id },
        { ...about, outcome: 'denied', actorAccountId: w.southAdmin.account.id, actorRoles: [] },
      ]);
    });

    it.each<[Caller, number]>([
      ['northAdmin', 403],
      ['bothAdmin', 403],
      ['operator', 200],
    ])('%s moving a clinic to another time zone gets %i', async (who, status) => {
      await change(who, 'north', { version: 1, timeZone: 'America/Denver' }).expect(status);
      expect((await stored('north')).timeZone).toBe(
        status === 200 ? 'America/Denver' : 'America/Chicago',
      );
    });

    it('does not bring back a role that ended today, by moving the clinic west', async () => {
      // Dana is an admin and a physician at South, in Auckland. Her physician role is taken
      // away, so its last day was yesterday there. In Chicago it is usually still yesterday.
      const dana = await w.person(w.ours, [
        { clinic: w.south, role: 'clinic_admin' },
        { clinic: w.south, role: 'physician' },
      ]);
      const south = `/api/v1/clinics/${w.south.id}`;
      await t
        .http()
        .put(`/api/v1/staff/${dana.id}/assignments`)
        .set(as('southAdmin'))
        .send({ assignments: [{ clinicId: w.south.id, roles: ['clinic_admin'] }] })
        .expect(200);

      const moved = await t
        .http()
        .patch(south)
        .set({ 'x-caller': dana.key })
        .send({ version: 1, timeZone: 'America/Chicago', phone: '555-0142' })
        .expect(403);
      expect(moved.body.code).toBe('forbidden');
      expect(await stored('south')).toMatchObject({
        timeZone: 'Pacific/Auckland',
        phone: null,
        version: 1,
      });
      const denied = await t.prisma.auditEvent.findMany({ where: { outcome: 'denied' } });
      expect(denied).toMatchObject([
        {
          action: 'clinic.time-zone:update',
          clinicId: w.south.id,
          actorAccountId: dana.account.id,
        },
      ]);

      // Naming the zone the clinic already has changes nothing about dates, and is allowed.
      await t
        .http()
        .patch(south)
        .set({ 'x-caller': dana.key })
        .send({ version: 1, timeZone: 'Pacific/Auckland', phone: '555-0142' })
        .expect(200);
    });

    it('refuses a change that was based on an older version', async () => {
      await change('northAdmin', 'north', { version: 1, phone: '555-0142' }).expect(200);
      const late = await change('bothAdmin', 'north', { version: 1, phone: '555-0143' });
      expect(late.status).toBe(409);
      expect(late.body.code).toBe('outdated-version');
      expect(await stored('north')).toMatchObject({ phone: '555-0142', version: 2 });
    });

    it('lets only one of two changes made at the same moment through', async () => {
      const answers = await Promise.all([
        change('northAdmin', 'north', { version: 1, phone: '555-0142' }),
        change('bothAdmin', 'north', { version: 1, phone: '555-0143' }),
        change('operator', 'north', { version: 1, phone: '555-0144' }),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409]);
      const winner = answers.find((answer) => answer.status === 200);
      expect(await stored('north')).toMatchObject({ phone: winner?.body.phone, version: 2 });
    });

    it('keeps names unique inside a group only', async () => {
      const taken = await change('bothAdmin', 'south', { version: 1, name: 'North' }).expect(409);
      expect(taken.body.code).toBe('clinic-name-taken');
      expect(await stored('south')).toMatchObject({ name: 'South', version: 1 });
      await change('farAdmin', 'far', { version: 1, name: 'North' }).expect(200);
    });

    it.each([
      ['an unknown time zone', { version: 1, timeZone: 'Mars/Olympus' }, 'timeZone'],
      [
        'a field that cannot be set here',
        { version: 1, status: 'closed', city: 'Springfield' },
        '',
      ],
      ['nothing to change', { version: 1 }, ''],
      ['no version', { phone: '555-0142' }, 'version'],
      ['an empty name', { version: 1, name: ' ', city: 'Springfield' }, 'name'],
    ])('refuses %s', async (_, body, path) => {
      const answer = await change('northAdmin', 'north', body).expect(400);
      expect(answer.body.code).toBe('invalid-request');
      expect(answer.body.fields).toMatchObject([{ path }]);
      expect(answer.text).not.toContain('Mars');
      expect(await stored('north')).toMatchObject({
        name: 'North',
        city: null,
        status: 'active',
        version: 1,
      });
    });
  });
});
