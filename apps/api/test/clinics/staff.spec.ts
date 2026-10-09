import { addDays, localDateAt } from '@wardline/time';
import type { TestApp } from '../app';
import { buildWorld, STAFF_ROLES, startAppWithCallers, type Caller, type World } from './world';

type Place = 'north' | 'south' | 'far';
type Role = (typeof STAFF_ROLES)[number];
type Admin = 'northAdmin' | 'bothAdmin';
interface Listed {
  id: string;
  displayName: string;
  email?: string;
  assignments: { clinicId: string; role: Role }[];
}

const column = (date: string) => new Date(`${date}T00:00:00Z`);
const day = (date: Date | null) => date && date.toISOString().slice(0, 10);

describe('staff', () => {
  let t: TestApp;
  let w: World;
  const as = (who: Caller) => ({ 'x-caller': w[who].key });
  const today = (place: Place) => localDateAt(new Date(), w[place].timeZone);

  /** The roles someone holds with no end date, such as "north:nurse". */
  const rolesOf = async (staffMemberId: string) => {
    const rows = await t.prisma.staffAssignment.findMany({
      where: { staffMemberId, endsOn: null },
    });
    const place = (id: string) => (['north', 'south', 'far'] as const).find((p) => w[p].id === id);
    return rows.map((row) => `${place(row.clinicId)}:${row.role}`).sort();
  };
  const events = () =>
    t.prisma.outboxEvent.findMany({
      where: { type: 'staff.assignment-changed' },
      orderBy: { occurredAt: 'asc' },
    });
  const audited = (outcome: 'allowed' | 'denied') =>
    t.prisma.auditEvent.findMany({ where: { outcome }, orderBy: { occurredAt: 'asc' } });
  /**
   * What the audit log says was changed for one person, such as "given nurse north". Sorted,
   * because entries from one transaction carry the same time.
   */
  const changesTo = async (staffMemberId: string, by?: Admin) => {
    const rows = await audited('allowed');
    for (const row of rows) {
      expect(row).toMatchObject({ action: 'staff:manage', resourceId: staffMemberId });
      if (by) expect(row.actorAccountId).toBe(w[by].account.id);
    }
    return rows
      .map((row) => {
        const { change, role, clinicId } = row.detail as Record<string, string | undefined>;
        // The clinic is on the entry itself as well, where the other audit queries look.
        expect(row.clinicId).toBe(clinicId ?? null);
        const place = (['north', 'south', 'far'] as const).find((p) => w[p].id === clinicId);
        return [change, role, place].filter(Boolean).join(' ');
      })
      .sort();
  };

  beforeAll(async () => {
    t = await startAppWithCallers();
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await buildWorld(t);
  });

  describe('listing', () => {
    const list = (who: Caller, query = '') => t.http().get(`/api/v1/staff${query}`).set(as(who));
    const northPeople = () =>
      [w.physician, w.nurse, w.front_desk, w.billing, w.northAdmin, w.bothAdmin]
        .map((person) => person.id)
        .sort();
    const ids = (body: { items: Listed[] }) => body.items.map((person) => person.id).sort();

    it.each<[Role, Caller]>([
      ['physician', 'physician'],
      ['nurse', 'nurse'],
      ['front_desk', 'front_desk'],
      ['billing', 'billing'],
      ['clinic_admin', 'northAdmin'],
    ])('shows a %s who works at their own clinic, and nobody else', async (_, who) => {
      const atNorth = await list(who, `?clinicId=${w.north.id}`).expect(200);
      expect(ids(atNorth.body)).toEqual(northPeople());
      const everywhere = await list(who).expect(200);
      expect(ids(everywhere.body)).toEqual(northPeople());
      // The admin of both clinics is listed, without the role they hold at the other clinic.
      const both = everywhere.body.items.find((person: Listed) => person.id === w.bothAdmin.id);
      expect(both.assignments).toMatchObject([{ clinicId: w.north.id, role: 'clinic_admin' }]);

      await list(who, `?clinicId=${w.south.id}`).expect(403);
      const foreign = await list(who, `?clinicId=${w.far.id}`).expect(404);
      expect(foreign.body.code).toBe('clinic-not-found');
    });

    it('shows a system admin the whole group, and nothing of another group', async () => {
      const ours = await list('operator').expect(200);
      expect(ids(ours.body)).toEqual([...northPeople(), w.southAdmin.id, w.southNurse.id].sort());
      const south = await list('operator', `?clinicId=${w.south.id}`).expect(200);
      expect(ids(south.body)).toEqual([w.southAdmin.id, w.southNurse.id, w.bothAdmin.id].sort());
      await list('operator', `?clinicId=${w.far.id}`).expect(404);

      const theirs = await list('farOperator').expect(200);
      expect(ids(theirs.body)).toEqual([w.farAdmin.id]);
      expect(ids((await list('farAdmin').expect(200)).body)).toEqual([w.farAdmin.id]);
      await list('farAdmin', `?clinicId=${w.north.id}`).expect(404);
    });

    it('refuses patients, API keys and people who are not signed in', async () => {
      await list('patient').expect(403);
      await list('service').expect(403);
      await t.http().get('/api/v1/staff').expect(401);
    });

    it('shows sign-in addresses only to those who manage the person', async () => {
      const forNurse = await list('nurse').expect(200);
      expect(forNurse.body.items.every((person: Listed) => !('email' in person))).toBe(true);
      expect(forNurse.text).not.toContain('@example.com');

      const forAdmin = await list('northAdmin').expect(200);
      const emails = forAdmin.body.items.map((person: Listed) => person.email).sort();
      const expected = [w.physician, w.nurse, w.front_desk, w.billing, w.northAdmin, w.bothAdmin];
      expect(emails).toEqual(expected.map((person) => person.account.email).sort());
    });

    it('keeps a role until the end of its last day at the clinic', async () => {
      const [leaving, gone] = [w.physician, w.billing];
      const end = (staffMemberId: string, endsOn: string) =>
        t.prisma.staffAssignment.updateMany({
          where: { staffMemberId },
          data: { endsOn: column(endsOn) },
        });
      await end(leaving.id, today('north'));
      await end(gone.id, addDays(today('north'), -1));

      const { body } = await list('nurse', `?clinicId=${w.north.id}`).expect(200);
      expect(ids(body)).toContain(leaving.id);
      expect(ids(body)).not.toContain(gone.id);
      // The system admin still finds the person, with no roles.
      const all = await list('operator').expect(200);
      const found = all.body.items.find((person: Listed) => person.id === gone.id);
      expect(found.assignments).toEqual([]);
    });

    it('pages through people by name, each of them once', async () => {
      const seen: Listed[] = [];
      let cursor: string | null = null;
      do {
        const query: string = cursor ? `&cursor=${cursor}` : '';
        const { body } = await list('nurse', `?limit=4${query}`).expect(200);
        expect(body.items.length).toBeLessThanOrEqual(4);
        seen.push(...body.items);
        cursor = body.nextCursor;
      } while (cursor);
      expect(seen.map((person) => person.id).sort()).toEqual(northPeople());
      const names = seen.map((person) => person.displayName);
      expect(names).toEqual([...names].sort());
    });

    it('records a look at a clinic the person does not work at', async () => {
      await list('nurse', `?clinicId=${w.south.id}`).expect(403);
      expect(await audited('denied')).toMatchObject([
        { action: 'staff:read', clinicId: w.south.id, actorAccountId: w.nurse.account.id },
      ]);
    });
  });

  describe('inviting', () => {
    const EMAIL = 'new.person@example.com';
    const invite = (who: Caller, assignments: { clinicId: string; roles: string[] }[]) =>
      t
        .http()
        .post('/api/v1/staff')
        .set(as(who))
        .send({ email: EMAIL, givenName: 'New', familyName: 'Person', assignments });
    const invited = () => t.prisma.account.findMany({ where: { email: EMAIL } });

    it.each<[Caller, Place, number]>([
      ['physician', 'north', 403],
      ['nurse', 'north', 403],
      ['front_desk', 'north', 403],
      ['billing', 'north', 403],
      ['patient', 'north', 403],
      ['service', 'north', 403],
      ['northAdmin', 'north', 201],
      ['northAdmin', 'south', 403],
      ['northAdmin', 'far', 404],
      ['southAdmin', 'north', 403],
      ['southAdmin', 'south', 201],
      ['bothAdmin', 'north', 201],
      ['bothAdmin', 'south', 201],
      ['operator', 'north', 201],
      ['operator', 'south', 201],
      ['operator', 'far', 404],
      ['farAdmin', 'north', 404],
      ['farAdmin', 'far', 201],
      ['farOperator', 'north', 404],
      ['farOperator', 'far', 201],
    ])('%s inviting someone to %s gets %i', async (who, place, status) => {
      await invite(who, [{ clinicId: w[place].id, roles: ['nurse'] }]).expect(status);
      const accounts = await invited();
      const group = who.startsWith('far') ? w.theirs : w.ours;
      expect(accounts.map((account) => account.clinicGroupId)).toEqual(
        status === 201 ? [group.id] : [],
      );
    });

    it.each(STAFF_ROLES)('lets a clinic admin give the role %s at their clinic', async (role) => {
      const { body } = await invite('northAdmin', [{ clinicId: w.north.id, roles: [role] }]).expect(
        201,
      );
      expect(await rolesOf(body.id)).toEqual([`north:${role}`]);
    });

    it('creates an account that cannot sign in yet, and says what changed', async () => {
      const { body } = await t
        .http()
        .post('/api/v1/staff')
        .set(as('northAdmin'))
        .send({
          email: ' New.Person@Example.com ',
          givenName: 'New',
          familyName: 'Person',
          assignments: [{ clinicId: w.north.id, roles: ['nurse', 'front_desk', 'nurse'] }],
        })
        .expect(201);
      const starts = { startsOn: today('north'), endsOn: null };
      expect(body).toEqual({
        id: expect.any(String),
        givenName: 'New',
        familyName: 'Person',
        displayName: 'New Person',
        status: 'active',
        email: EMAIL,
        assignments: [
          { clinicId: w.north.id, role: 'nurse', ...starts },
          { clinicId: w.north.id, role: 'front_desk', ...starts },
        ],
      });
      const [account] = await invited();
      expect(account).toMatchObject({
        kind: 'staff',
        status: 'invited',
        passwordHash: null,
        clinicGroupId: w.ours.id,
      });
      const links = await t.prisma.outboxEvent.findMany({
        where: { type: 'account.password-reset-requested' },
      });
      expect(links).toMatchObject([{ payload: { accountId: account!.id, invitation: true } }]);
      expect(await events()).toMatchObject([
        { clinicGroupId: w.ours.id, payload: { staffMemberId: body.id, clinicId: w.north.id } },
      ]);
      expect(await changesTo(body.id, 'northAdmin')).toEqual([
        'given front_desk north',
        'given nurse north',
        'invited',
      ]);
    });

    it('does nothing when one of the clinics is not run by the admin', async () => {
      await invite('northAdmin', [
        { clinicId: w.north.id, roles: ['nurse'] },
        { clinicId: w.south.id, roles: ['nurse'] },
      ]).expect(403);
      expect(await invited()).toEqual([]);
      expect(await events()).toEqual([]);
      expect(await audited('denied')).toMatchObject([
        { action: 'staff:manage', clinicId: w.south.id, actorAccountId: w.northAdmin.account.id },
      ]);
    });

    it('accepts an address once in a group, and again in another group', async () => {
      const north = [{ clinicId: w.north.id, roles: ['nurse'] }];
      await invite('northAdmin', north).expect(201);
      const again = await invite('operator', north).expect(409);
      expect(again.body.code).toBe('email-taken');
      expect(again.text).not.toContain(EMAIL);
      await invite('farAdmin', [{ clinicId: w.far.id, roles: ['nurse'] }]).expect(201);
      expect(await invited()).toHaveLength(2);
    });

    it('does not say whether a patient has the address', async () => {
      const OTHER = 'second.person@example.com';
      await t.prisma.account.createMany({
        data: [EMAIL, OTHER].map((email) => ({
          clinicGroupId: w.ours.id,
          kind: 'patient' as const,
          status: 'active' as const,
          email,
        })),
      });
      const north = [{ clinicId: w.north.id, roles: ['nurse'] }];
      const first = await invite('northAdmin', north).expect(201);
      expect(first.body.email).toBe(EMAIL);
      await t
        .http()
        .post('/api/v1/staff')
        .set(as('operator'))
        .send({ email: OTHER, givenName: 'Second', familyName: 'Person', assignments: north })
        .expect(201);
      const kinds = (await invited()).map((account) => account.kind).sort();
      expect(kinds).toEqual(['patient', 'staff']);

      // Only another staff account stands in the way.
      const again = await invite('operator', north).expect(409);
      expect(again.body.code).toBe('email-taken');
    });

    it('creates one person when two admins invite the same address at once', async () => {
      const north = [{ clinicId: w.north.id, roles: ['nurse'] }];
      const answers = await Promise.all([invite('northAdmin', north), invite('bothAdmin', north)]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
      expect(await invited()).toHaveLength(1);
    });

    it('refuses a closed clinic, and requests that name no role', async () => {
      await invite('northAdmin', [{ clinicId: w.north.id, roles: [] }]).expect(400);
      await invite('northAdmin', []).expect(400);
      await invite('bothAdmin', [
        { clinicId: w.north.id, roles: ['nurse'] },
        { clinicId: w.north.id, roles: ['billing'] },
      ]).expect(400);
      await invite('northAdmin', [{ clinicId: w.north.id, roles: ['system_admin'] }]).expect(400);

      // A role at a closed clinic counts for nothing, so only a system admin gets this far.
      await t.prisma.clinic.update({ where: { id: w.north.id }, data: { status: 'closed' } });
      await invite('northAdmin', [{ clinicId: w.north.id, roles: ['nurse'] }]).expect(403);
      const closed = await invite('operator', [{ clinicId: w.north.id, roles: ['nurse'] }]);
      expect(closed.status).toBe(422);
      expect(closed.body.code).toBe('clinic-closed');
      expect(await invited()).toEqual([]);
    });
  });

  describe('changing roles', () => {
    const set = (who: Caller, staffMemberId: string, places: Partial<Record<Place, Role[]>>) =>
      t
        .http()
        .put(`/api/v1/staff/${staffMemberId}/assignments`)
        .set(as(who))
        .send({
          assignments: Object.entries(places).map(([place, roles]) => ({
            clinicId: w[place as Place].id,
            roles,
          })),
        });

    // Everyone tries to make the nurse from South a billing clerk somewhere.
    it.each<[Caller, Place, number]>([
      ['physician', 'north', 403],
      ['nurse', 'north', 403],
      ['front_desk', 'north', 403],
      ['billing', 'north', 403],
      ['patient', 'north', 403],
      ['service', 'north', 403],
      ['physician', 'south', 403],
      ['northAdmin', 'north', 200],
      ['northAdmin', 'south', 403],
      ['northAdmin', 'far', 404],
      ['southAdmin', 'north', 403],
      ['southAdmin', 'south', 200],
      ['southAdmin', 'far', 404],
      ['bothAdmin', 'north', 200],
      ['bothAdmin', 'south', 200],
      ['operator', 'north', 200],
      ['operator', 'south', 200],
      ['operator', 'far', 404],
      ['farAdmin', 'north', 404],
      ['farAdmin', 'far', 404],
      ['farOperator', 'south', 404],
      ['farOperator', 'far', 404],
    ])('%s giving someone a role at %s gets %i', async (who, place, status) => {
      await set(who, w.southNurse.id, { [place]: ['billing'] }).expect(status);
      const roles = await rolesOf(w.southNurse.id);
      if (status !== 200) expect(roles).toEqual(['south:nurse']);
      else if (place === 'south') expect(roles).toEqual(['south:billing']);
      else expect(roles).toEqual(['north:billing', 'south:nurse']);
    });

    it.each(STAFF_ROLES)('lets a clinic admin give the role %s at their clinic', async (role) => {
      await set('northAdmin', w.southNurse.id, { north: [role] }).expect(200);
      expect(await rolesOf(w.southNurse.id)).toEqual([`north:${role}`, 'south:nurse'].sort());
    });

    it.each<[Admin, Partial<Record<Place, Role[]>>]>([
      ['northAdmin', { north: ['clinic_admin', 'physician'] }],
      ['northAdmin', { north: [] }],
      ['bothAdmin', { south: ['clinic_admin', 'billing'] }],
      ['bothAdmin', { south: [] }],
      ['bothAdmin', { north: ['clinic_admin'], south: ['clinic_admin'] }],
    ])('refuses %s changing their own roles to %j', async (who, places) => {
      const before = await rolesOf(w[who].id);
      const answer = await set(who, w[who].id, places).expect(403);
      expect(answer.body.code).toBe('own-roles');
      expect(await rolesOf(w[who].id)).toEqual(before);
      expect(await events()).toEqual([]);
      expect(await audited('denied')).toMatchObject([
        { action: 'staff:manage', resourceId: w[who].id, actorAccountId: w[who].account.id },
      ]);
    });

    it('lets another admin change an admin, at the clinic they both run', async () => {
      await set('northAdmin', w.bothAdmin.id, { north: ['nurse'] }).expect(200);
      expect(await rolesOf(w.bothAdmin.id)).toEqual(['north:nurse', 'south:clinic_admin']);
      await set('northAdmin', w.bothAdmin.id, { south: [] }).expect(403);
      expect(await rolesOf(w.bothAdmin.id)).toEqual(['north:nurse', 'south:clinic_admin']);
    });

    it('goes by the roles an admin holds now, not by those they signed in with', async () => {
      // The caller in this test still claims to be an admin at North, as a request would that
      // was authenticated a moment before the role was taken away.
      await set('operator', w.northAdmin.id, { north: ['nurse'] }).expect(200);
      await set('northAdmin', w.southNurse.id, { north: ['billing'] }).expect(403);
      expect(await rolesOf(w.southNurse.id)).toEqual(['south:nurse']);

      const invite = await t
        .http()
        .post('/api/v1/staff')
        .set(as('northAdmin'))
        .send({
          email: 'late@example.com',
          givenName: 'Late',
          familyName: 'Invite',
          assignments: [{ clinicId: w.north.id, roles: ['nurse'] }],
        });
      expect(invite.status).toBe(403);
      expect(await t.prisma.account.count({ where: { email: 'late@example.com' } })).toBe(0);
      await t.http().post(`/api/v1/staff/${w.nurse.id}/leave`).set(as('northAdmin')).expect(403);
      expect(await rolesOf(w.nurse.id)).toEqual(['north:nurse']);
    });

    it('keeps one admin when two admins of a clinic remove each other at once', async () => {
      const admin = () => w.person(w.ours, [{ clinic: w.north, role: 'clinic_admin' }]);
      const remove = (by: { key: string }, id: string) =>
        t
          .http()
          .put(`/api/v1/staff/${id}/assignments`)
          .set({ 'x-caller': by.key })
          .send({ assignments: [{ clinicId: w.north.id, roles: [] }] });
      for (let round = 0; round < 6; round += 1) {
        const [a, b] = [await admin(), await admin()];
        const answers = await Promise.all([remove(a, b.id), remove(b, a.id)]);
        expect(answers.map((answer) => answer.status).sort()).toEqual([200, 403]);
        const left = [...(await rolesOf(a.id)), ...(await rolesOf(b.id))];
        expect(left).toEqual(['north:clinic_admin']);
      }
    });

    it('replaces the roles at the clinics named, and leaves the others alone', async () => {
      const floater = await w.person(w.ours, [
        { clinic: w.north, role: 'nurse' },
        { clinic: w.north, role: 'billing' },
        { clinic: w.south, role: 'nurse' },
      ]);
      const { body } = await set('northAdmin', floater.id, { north: ['physician', 'nurse'] });
      // The admin at North is told about North only.
      expect(body.assignments).toEqual([
        { clinicId: w.north.id, role: 'physician', startsOn: today('north'), endsOn: null },
        { clinicId: w.north.id, role: 'nurse', startsOn: '2026-01-01', endsOn: null },
      ]);
      expect(await rolesOf(floater.id)).toEqual(['north:nurse', 'north:physician', 'south:nurse']);
      const ended = await t.prisma.staffAssignment.findFirstOrThrow({
        where: { staffMemberId: floater.id, role: 'billing' },
      });
      expect(day(ended.endsOn)! < today('north')).toBe(true);

      expect(await events()).toMatchObject([
        { payload: { staffMemberId: floater.id, clinicId: w.north.id } },
      ]);
      // The role that stayed is not mentioned, and neither is the other clinic.
      expect(await changesTo(floater.id, 'northAdmin')).toEqual([
        'given physician north',
        'taken billing north',
      ]);
    });

    it('ends a role at once, by the calendar of its clinic', async () => {
      await set('southAdmin', w.southNurse.id, { south: [] }).expect(200);
      const [row] = await t.prisma.staffAssignment.findMany({
        where: { staffMemberId: w.southNurse.id },
      });
      expect(day(row!.endsOn)).toBe(addDays(today('south'), -1));

      const list = await t
        .http()
        .get(`/api/v1/staff?clinicId=${w.south.id}`)
        .set(as('southAdmin'))
        .expect(200);
      const listed = list.body.items.map((person: Listed) => person.id);
      expect(listed).not.toContain(w.southNurse.id);
    });

    it('reopens the same row when a role comes back', async () => {
      await set('southAdmin', w.southNurse.id, { south: [] }).expect(200);
      await set('southAdmin', w.southNurse.id, { south: ['nurse'] }).expect(200);
      const rows = await t.prisma.staffAssignment.findMany({
        where: { staffMemberId: w.southNurse.id },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ role: 'nurse', endsOn: null });
      expect(day(rows[0]!.startsOn)).toBe(today('south'));
    });

    it('changes nothing, and says nothing, when the roles are already as asked', async () => {
      await set('southAdmin', w.southNurse.id, { south: ['nurse'] }).expect(200);
      expect(await events()).toEqual([]);
      expect(await audited('allowed')).toEqual([]);
    });

    it('does none of it when one of the clinics is not run by the admin', async () => {
      const answer = await set('northAdmin', w.southNurse.id, { north: ['nurse'], south: [] });
      expect(answer.status).toBe(403);
      expect(answer.body.code).toBe('forbidden');
      expect(await rolesOf(w.southNurse.id)).toEqual(['south:nurse']);
      expect(await audited('denied')).toMatchObject([
        { action: 'staff:manage', resourceId: w.southNurse.id, clinicId: w.south.id },
      ]);
    });

    it('reports a person in another group as missing, to admins and system admins', async () => {
      for (const who of ['northAdmin', 'bothAdmin', 'operator'] as const) {
        const answer = await set(who, w.farAdmin.id, { north: ['nurse'] }).expect(404);
        expect(answer.body.code).toBe('staff-member-not-found');
      }
      expect(await rolesOf(w.farAdmin.id)).toEqual(['far:clinic_admin']);
      expect(await t.prisma.staffAssignment.count({ where: { clinicId: w.north.id } })).toBe(6);
    });

    it('takes roles away at a closed clinic, and gives none there', async () => {
      await t.prisma.clinic.update({ where: { id: w.south.id }, data: { status: 'closed' } });
      const answer = await set('operator', w.southNurse.id, { south: ['nurse', 'billing'] });
      expect(answer.status).toBe(422);
      expect(answer.body.code).toBe('clinic-closed');
      await set('southAdmin', w.southNurse.id, { south: [] }).expect(403);
      await set('operator', w.southNurse.id, { south: [] }).expect(200);
      expect(await rolesOf(w.southNurse.id)).toEqual([]);
    });

    it('refuses a request that names a clinic twice, or a role that is not a staff role', async () => {
      const put = (assignments: unknown) =>
        t
          .http()
          .put(`/api/v1/staff/${w.southNurse.id}/assignments`)
          .set(as('operator'))
          .send({ assignments });
      const south = w.south.id;
      await put([
        { clinicId: south, roles: ['nurse'] },
        { clinicId: south, roles: [] },
      ]).expect(400);
      await put([{ clinicId: south, roles: ['system_admin'] }]).expect(400);
      await put([{ clinicId: south, roles: ['patient'] }]).expect(400);
      await put([]).expect(400);
      expect(await rolesOf(w.southNurse.id)).toEqual(['south:nurse']);
    });
  });

  describe('leaving', () => {
    const leave = (who: Caller, staffMemberId: string) =>
      t.http().post(`/api/v1/staff/${staffMemberId}/leave`).set(as(who));
    const member = (id: string) =>
      t.prisma.staffMember.findUniqueOrThrow({ where: { id }, include: { account: true } });
    const session = (account: { id: string; clinicGroupId: string }, tokenHash: string) =>
      t.prisma.session.create({
        data: {
          clinicGroupId: account.clinicGroupId,
          accountId: account.id,
          tokenHash,
          mfaVerifiedAt: new Date(),
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      });

    // The nurse works at North only.
    it.each<[Caller, number]>([
      ['physician', 403],
      ['front_desk', 403],
      ['billing', 403],
      ['patient', 403],
      ['service', 403],
      ['northAdmin', 204],
      ['southAdmin', 403],
      ['bothAdmin', 204],
      ['operator', 204],
      ['farAdmin', 404],
      ['farOperator', 404],
    ])('%s ending the work of a nurse at North gets %i', async (who, status) => {
      await leave(who, w.nurse.id).expect(status);
      const now = await member(w.nurse.id);
      expect(now.status).toBe(status === 204 ? 'left' : 'active');
      expect(now.account.status).toBe(status === 204 ? 'disabled' : 'active');
      expect(await rolesOf(w.nurse.id)).toEqual(status === 204 ? [] : ['north:nurse']);
    });

    it.each<[Caller, number, string | undefined]>([
      ['northAdmin', 403, 'works-elsewhere'],
      ['southAdmin', 403, 'works-elsewhere'],
      ['bothAdmin', 204, undefined],
      ['operator', 204, undefined],
    ])('%s ending the work of someone at both clinics gets %i', async (who, status, code) => {
      const floater = await w.person(w.ours, [
        { clinic: w.north, role: 'nurse' },
        { clinic: w.south, role: 'billing' },
      ]);
      const answer = await leave(who, floater.id).expect(status);
      expect(answer.body.code).toBe(code);
      expect((await member(floater.id)).status).toBe(status === 204 ? 'left' : 'active');
      expect(await rolesOf(floater.id)).toEqual(
        status === 204 ? [] : ['north:nurse', 'south:billing'],
      );
    });

    it('ends roles, account and sessions together, and nobody else is touched', async () => {
      const floater = await w.person(w.ours, [
        { clinic: w.north, role: 'nurse' },
        { clinic: w.south, role: 'billing' },
      ]);
      await session(floater.account, 'synthetic-1');
      await session(floater.account, 'synthetic-2');
      const kept = await session(w.nurse.account, 'synthetic-3');
      const foreign = await session(w.farAdmin.account, 'synthetic-4');

      await leave('bothAdmin', floater.id).expect(204);

      const sessions = await t.prisma.session.findMany({ orderBy: { tokenHash: 'asc' } });
      expect(sessions.map((row) => row.revokedAt !== null)).toEqual([true, true, false, false]);
      expect(sessions.slice(2).map((row) => row.id)).toEqual([kept.id, foreign.id]);

      const rows = await t.prisma.staffAssignment.findMany({
        where: { staffMemberId: floater.id },
        orderBy: { role: 'asc' },
      });
      expect(rows.map((row) => day(row.endsOn))).toEqual([
        addDays(today('north'), -1),
        addDays(today('south'), -1),
      ]);
      const changed = (await events()).map((event) => event.payload);
      expect(changed).toHaveLength(2);
      expect(changed).toEqual(
        expect.arrayContaining([
          { staffMemberId: floater.id, clinicId: w.north.id },
          { staffMemberId: floater.id, clinicId: w.south.id },
        ]),
      );
      expect(await changesTo(floater.id, 'bothAdmin')).toEqual([
        'left',
        'taken billing south',
        'taken nurse north',
      ]);
      expect((await member(w.nurse.id)).account.status).toBe('active');
      expect(await rolesOf(w.nurse.id)).toEqual(['north:nurse']);
    });

    it('takes the person off the list, and their roles cannot come back', async () => {
      await leave('northAdmin', w.nurse.id).expect(204);
      const list = await t.http().get('/api/v1/staff').set(as('northAdmin')).expect(200);
      expect(list.body.items.map((person: Listed) => person.id)).not.toContain(w.nurse.id);

      const again = await t
        .http()
        .put(`/api/v1/staff/${w.nurse.id}/assignments`)
        .set(as('northAdmin'))
        .send({ assignments: [{ clinicId: w.north.id, roles: ['nurse'] }] })
        .expect(409);
      expect(again.body.code).toBe('staff-left');
      expect(await rolesOf(w.nurse.id)).toEqual([]);
    });

    it('can be asked twice by a system admin, and does its work once', async () => {
      await leave('operator', w.nurse.id).expect(204);
      await leave('operator', w.nurse.id).expect(204);
      expect(await events()).toHaveLength(1);
      expect(await changesTo(w.nurse.id)).toEqual(['left', 'taken nurse north']);

      // Someone who has left holds no role, so a clinic admin is refused, and it is recorded.
      const answer = await leave('northAdmin', w.nurse.id).expect(403);
      expect(answer.body.code).toBe('forbidden');
      expect(await audited('denied')).toMatchObject([
        { action: 'staff:manage', resourceId: w.nurse.id, actorAccountId: w.northAdmin.account.id },
      ]);
    });

    it.each<Admin>(['northAdmin', 'bothAdmin'])('refuses %s ending their own work', async (who) => {
      const before = await rolesOf(w[who].id);
      const answer = await leave(who, w[who].id).expect(403);
      expect(answer.body.code).toBe('own-roles');
      expect((await member(w[who].id)).status).toBe('active');
      expect(await rolesOf(w[who].id)).toEqual(before);
    });

    it('leaves someone with no roles to the system admin', async () => {
      const idle = await w.person(w.ours, []);
      const answer = await leave('bothAdmin', idle.id).expect(403);
      expect(answer.body.code).toBe('forbidden');
      expect((await member(idle.id)).status).toBe('active');
      await leave('operator', idle.id).expect(204);
      expect((await member(idle.id)).account.status).toBe('disabled');
    });

    it('reports a person in another group as missing', async () => {
      await session(w.farAdmin.account, 'synthetic-1');
      for (const who of ['northAdmin', 'bothAdmin', 'operator'] as const) {
        const answer = await leave(who, w.farAdmin.id).expect(404);
        expect(answer.body.code).toBe('staff-member-not-found');
      }
      expect(await member(w.farAdmin.id)).toMatchObject({
        status: 'active',
        account: { status: 'active' },
      });
      expect(await t.prisma.session.count({ where: { revokedAt: null } })).toBe(1);
      expect(await rolesOf(w.farAdmin.id)).toEqual(['far:clinic_admin']);
    });

    it('ends the work of one admin when two admins end each other at once', async () => {
      for (let round = 0; round < 6; round += 1) {
        const a = await w.person(w.ours, [{ clinic: w.north, role: 'clinic_admin' }]);
        const b = await w.person(w.ours, [{ clinic: w.north, role: 'clinic_admin' }]);
        const answers = await Promise.all([
          t.http().post(`/api/v1/staff/${b.id}/leave`).set({ 'x-caller': a.key }),
          t.http().post(`/api/v1/staff/${a.id}/leave`).set({ 'x-caller': b.key }),
        ]);
        expect(answers.map((answer) => answer.status).sort()).toEqual([204, 403]);
        const statuses = [(await member(a.id)).status, (await member(b.id)).status].sort();
        expect(statuses).toEqual(['active', 'left']);
        const still = [...(await rolesOf(a.id)), ...(await rolesOf(b.id))];
        expect(still).toEqual(['north:clinic_admin']);
      }
    });

    it('never leaves a role open when a grant and a leave arrive together', async () => {
      for (let round = 0; round < 6; round += 1) {
        const person = await w.person(w.ours, [{ clinic: w.north, role: 'nurse' }]);
        const [left, granted] = await Promise.all([
          leave('northAdmin', person.id),
          t
            .http()
            .put(`/api/v1/staff/${person.id}/assignments`)
            .set(as('southAdmin'))
            .send({ assignments: [{ clinicId: w.south.id, roles: ['billing'] }] }),
        ]);
        const { status } = await member(person.id);
        const roles = await rolesOf(person.id);
        // Whichever came first decides. The other one sees what it did.
        if (left.status === 204) {
          expect([granted.status, granted.body.code]).toEqual([409, 'staff-left']);
          expect([status, roles]).toEqual(['left', []]);
        } else {
          expect([left.status, left.body.code]).toEqual([403, 'works-elsewhere']);
          expect(granted.status).toBe(200);
          expect([status, roles]).toEqual(['active', ['north:nurse', 'south:billing']]);
        }
      }
    });
  });
});
