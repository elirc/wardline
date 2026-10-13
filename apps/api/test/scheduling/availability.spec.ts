import { Database } from '../../src/platform/database';
import { lockProvider } from '../../src/modules/scheduling/scheduling.sql';
import { startApp, type TenantContext, type TestApp } from '../app';
import { asPatient, asStaff, block, clinicGroup, type World } from './world';

const HOUR = 3_600_000;
const fromNow = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

describe('providers and their availability', () => {
  let t: TestApp;
  let w: World;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  const hoursOf = (providerId: string) => `/api/v1/providers/${providerId}/availability`;
  const awayOf = (providerId: string) => `/api/v1/providers/${providerId}/exceptions`;

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await clinicGroup(t.make);
  });

  describe('the providers at a clinic', () => {
    it('are listed by name, without people who left or work elsewhere', async () => {
      const { group, north, south } = w;
      const add = async (displayName: string, clinic = north, endsOn?: string) => {
        const person = await t.make.staff(group, [{ clinic, role: 'nurse' }], { displayName });
        if (endsOn) {
          await t.prisma.staffAssignment.updateMany({
            where: { staffMemberId: person.staffMember.id },
            data: { endsOn: new Date(endsOn) },
          });
        }
        return { person, provider: await t.make.provider(person.staffMember) };
      };
      const zola = await add('Nurse Zola');
      const south1 = await add('Nurse Elsewhere', south);
      await add('Nurse Moved On', north, '2020-01-31');
      const gone = await add('Nurse Gone');
      await t.prisma.staffMember.update({
        where: { id: gone.person.staffMember.id },
        data: { status: 'left' },
      });
      // Holds a role at the clinic, and cannot be booked.
      await t.make.staff(group, [{ clinic: north, role: 'physician' }], { displayName: 'Dr No' });

      const atNorth = await as(w.as.front_desk).get(`/api/v1/providers?clinicId=${north.id}`);
      expect(atNorth.status).toBe(200);
      expect(atNorth.body).toEqual({
        items: [
          {
            id: w.provider.id,
            staffMemberId: w.staff.physician.staffMember.id,
            displayName: 'Dr Abara',
          },
          {
            id: zola.provider.id,
            staffMemberId: zola.person.staffMember.id,
            displayName: 'Nurse Zola',
          },
        ],
      });

      const atSouth = await as(asPatient(group)).get(`/api/v1/providers?clinicId=${south.id}`);
      expect(atSouth.body.items).toMatchObject([{ id: south1.provider.id }]);
    });

    it('need a clinic, and one the caller works at', async () => {
      await as(w.as.nurse).get('/api/v1/providers').expect(400);
      await as(w.as.nurse).get(`/api/v1/providers?clinicId=${w.south.id}`).expect(403);
      const unknown = '0197a5b0-0000-7000-8000-00000000000a';
      const response = await as(w.as.patient).get(`/api/v1/providers?clinicId=${unknown}`);
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('clinic-not-found');
    });
  });

  describe('replacing a weekday', () => {
    const monday = (blocks: object[], clinic = w.north) => ({
      clinicId: clinic.id,
      weekday: 1,
      blocks,
    });

    it('stores the blocks and answers with the hours at that clinic', async () => {
      const blocks = [
        block('13:00', '17:00', { capacity: 4, validTo: '2026-06-28' }),
        block('08:30', '12:00'),
      ];
      const response = await as(w.as.clinic_admin).put(hoursOf(w.provider.id)).send(monday(blocks));
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        providerId: w.provider.id,
        blocks: [
          {
            id: expect.any(String),
            clinicId: w.north.id,
            weekday: 1,
            startsLocal: '08:30',
            endsLocal: '12:00',
            capacity: 1,
            validFrom: '2026-01-05',
            validTo: null,
          },
          {
            id: expect.any(String),
            clinicId: w.north.id,
            weekday: 1,
            startsLocal: '13:00',
            endsLocal: '17:00',
            capacity: 4,
            validFrom: '2026-01-05',
            validTo: '2026-06-28',
          },
        ],
        exceptions: [],
      });
      const read = await as(w.as.nurse).get(hoursOf(w.provider.id)).expect(200);
      expect(read.body).toEqual(response.body);
    });

    it('leaves other weekdays and other clinics as they were', async () => {
      const { provider, staff, north, south } = w;
      // Dr Abara also works at the south clinic, where somebody else is the admin.
      await t.prisma.staffAssignment.create({
        data: {
          clinicGroupId: w.group.id,
          staffMemberId: staff.physician.staffMember.id,
          clinicId: south.id,
          role: 'physician',
          startsOn: new Date('2026-01-01'),
        },
      });
      const admin = asStaff(
        staff.clinic_admin,
        { clinic: north, role: 'clinic_admin' },
        { clinic: south, role: 'clinic_admin' },
      );
      const put = (body: object) => as(admin).put(hoursOf(provider.id)).send(body).expect(200);
      await put(monday([block('09:00', '12:00')]));
      await put({ ...monday([block('09:00', '11:00')]), weekday: 2 });
      await put(monday([block('14:00', '18:00')], south));

      await put(monday([block('10:00', '12:00'), block('13:00', '15:00')]));
      const all = await as(admin).get(hoursOf(provider.id)).expect(200);
      const summary = (all.body.blocks as Record<string, unknown>[]).map(
        (b) => `${b.clinicId === north.id ? 'north' : 'south'} ${b.weekday} ${b.startsLocal}`,
      );
      expect(summary.sort()).toEqual([
        'north 1 10:00',
        'north 1 13:00',
        'north 2 09:00',
        'south 1 14:00',
      ]);

      // Someone who works only at the north clinic does not see the hours at the south one.
      const mine = await as(w.as.front_desk).get(hoursOf(provider.id)).expect(200);
      expect(mine.body.blocks).toHaveLength(3);
      await as(w.as.front_desk)
        .get(`${hoursOf(provider.id)}?clinicId=${south.id}`)
        .expect(403);

      const cleared = await put(monday([]));
      expect(cleared.body.blocks).toMatchObject([{ weekday: 2 }]);
    });

    it('refuses blocks that overlap, and names the one that does', async () => {
      const blocks = [block('09:00', '12:00'), block('11:00', '13:00')];
      const response = await as(w.as.clinic_admin).put(hoursOf(w.provider.id)).send(monday(blocks));
      expect(response.status).toBe(400);
      expect(response.body.fields).toEqual([{ path: 'blocks.1', message: expect.any(String) }]);

      // The same hours are fine when one block ends before the other begins to apply.
      const change = [
        block('09:00', '12:00', { validTo: '2026-03-29' }),
        block('09:00', '13:00', { validFrom: '2026-03-30' }),
      ];
      await as(w.as.clinic_admin).put(hoursOf(w.provider.id)).send(monday(change)).expect(200);
    });

    it('refuses hours at a clinic where the provider does not work', async () => {
      const admin = asStaff(w.staff.clinic_admin, { clinic: w.south, role: 'clinic_admin' });
      const response = await as(admin)
        .put(hoursOf(w.provider.id))
        .send(monday([block('09:00', '12:00')], w.south));
      expect(response.status).toBe(422);
      expect(response.body.code).toBe('provider-not-at-clinic');
    });

    it('lets a physician change their own hours and nobody else’s', async () => {
      const colleague = await t.make.staff(w.group, [{ clinic: w.north, role: 'physician' }]);
      const other = await t.make.provider(colleague.staffMember);
      const body = monday([block('09:00', '12:00')]);

      await as(w.as.physician).put(hoursOf(w.provider.id)).send(body).expect(200);
      await as(w.as.physician).put(hoursOf(other.id)).send(body).expect(403);
      expect(await t.prisma.providerAvailability.count({ where: { providerId: other.id } })).toBe(
        0,
      );
      expect(await t.prisma.auditEvent.findMany({ where: { outcome: 'denied' } })).toMatchObject([
        {
          action: 'availability:update',
          resourceType: 'provider',
          resourceId: other.id,
          clinicId: w.north.id,
          actorAccountId: w.staff.physician.account.id,
          actorRoles: ['physician'],
        },
      ]);
    });

    it('keeps a clinic admin to their own clinics', async () => {
      const admin = asStaff(w.staff.clinic_admin, { clinic: w.south, role: 'clinic_admin' });
      const body = monday([block('09:00', '12:00')]);
      await as(admin).put(hoursOf(w.provider.id)).send(body).expect(403);
      // Being a physician elsewhere does not make the hours at this clinic their own to change.
      const elsewhere = asStaff(w.staff.physician, { clinic: w.south, role: 'physician' });
      await as(elsewhere).put(hoursOf(w.provider.id)).send(body).expect(403);
    });

    it('ends with the blocks of one request when several arrive at once', async () => {
      const starts = ['06:00', '07:00', '08:00', '09:00', '10:00', '11:00', '12:00', '13:00'];
      caller = w.as.clinic_admin;
      const responses = await Promise.all(
        starts.map((start) =>
          t
            .http()
            .put(hoursOf(w.provider.id))
            .send(monday([block(start, '20:00')])),
        ),
      );
      expect(responses.map((response) => response.status)).toEqual(starts.map(() => 200));
      const read = await as(w.as.clinic_admin).get(hoursOf(w.provider.id)).expect(200);
      expect(read.body.blocks).toHaveLength(1);
    });

    it('waits for whoever holds the provider’s lock', async () => {
      const db = t.app.get(Database);
      const ctx = w.as.clinic_admin;
      let answered = false;
      const response = await db.transaction(ctx, async (tx) => {
        expect(await lockProvider(tx, w.group.id, w.provider.id)).toEqual({
          id: w.provider.id,
          staffMemberId: w.staff.physician.staffMember.id,
        });
        const pending = as(ctx)
          .put(hoursOf(w.provider.id))
          .send(monday([block('09:00', '12:00')]))
          .then((result) => {
            answered = true;
            return result;
          });
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(answered).toBe(false);
        return { pending };
      });
      expect((await response.pending).status).toBe(200);
    });
  });

  describe('exceptions', () => {
    const away = (more: object = {}) => ({
      clinicId: w.north.id,
      startsAt: fromNow(24),
      endsAt: fromNow(32),
      reason: 'Training day',
      ...more,
    });

    it('are added, shown to staff until they end, and taken away again', async () => {
      const body = away();
      const created = await as(w.as.physician).post(awayOf(w.provider.id)).send(body);
      expect(created.status).toBe(201);
      expect(created.body).toEqual({
        id: expect.any(String),
        providerId: w.provider.id,
        ...body,
        appointments: [],
      });
      const { appointments: _none, ...exception } = created.body;
      // One that is already over is history, and not on the list.
      await t.prisma.availabilityException.create({
        data: {
          clinicGroupId: w.group.id,
          providerId: w.provider.id,
          clinicId: w.north.id,
          startsAt: new Date(fromNow(-48)),
          endsAt: new Date(fromNow(-24)),
          reason: 'Last week',
        },
      });

      const seen = await as(w.as.front_desk).get(hoursOf(w.provider.id)).expect(200);
      expect(seen.body.exceptions).toEqual([exception]);

      const one = `${awayOf(w.provider.id)}/${exception.id}`;
      await as(w.as.clinic_admin).delete(one).expect(204);
      const after = await as(w.as.front_desk).get(hoursOf(w.provider.id)).expect(200);
      expect(after.body.exceptions).toEqual([]);
      const again = await as(w.as.clinic_admin).delete(one);
      expect(again.status).toBe(404);
      expect(again.body.code).toBe('exception-not-found');
    });

    it('are not shown to patients', async () => {
      await as(w.as.clinic_admin).post(awayOf(w.provider.id)).send(away()).expect(201);
      const seen = await as(w.as.patient).get(hoursOf(w.provider.id)).expect(200);
      expect(seen.body).toEqual({ providerId: w.provider.id, blocks: [] });
    });

    it('must end after they start, and in the future', async () => {
      const backwards = away({ startsAt: fromNow(32), endsAt: fromNow(24) });
      const invalid = await as(w.as.clinic_admin).post(awayOf(w.provider.id)).send(backwards);
      expect(invalid.status).toBe(400);
      expect(invalid.body.fields).toEqual([{ path: 'endsAt', message: expect.any(String) }]);

      const over = away({ startsAt: fromNow(-8), endsAt: fromNow(-1) });
      const past = await as(w.as.clinic_admin).post(awayOf(w.provider.id)).send(over);
      expect(past.status).toBe(422);
      expect(past.body.code).toBe('exception-in-the-past');
      // One that has started and not ended is still worth recording.
      const running = away({ startsAt: fromNow(-1), endsAt: fromNow(1) });
      await as(w.as.clinic_admin).post(awayOf(w.provider.id)).send(running).expect(201);
    });

    it('belong to the provider and the clinic they were made for', async () => {
      const colleague = await t.make.staff(w.group, [{ clinic: w.north, role: 'physician' }]);
      const other = await t.make.provider(colleague.staffMember);
      const mine = await as(w.as.physician).post(awayOf(w.provider.id)).send(away()).expect(201);
      const theirs = await as(w.as.clinic_admin).post(awayOf(other.id)).send(away()).expect(201);

      await as(w.as.physician).post(awayOf(other.id)).send(away()).expect(403);
      await as(w.as.physician)
        .delete(`${awayOf(other.id)}/${theirs.body.id}`)
        .expect(403);
      // Under the wrong provider, it is not there.
      await as(w.as.clinic_admin)
        .delete(`${awayOf(other.id)}/${mine.body.id}`)
        .expect(404);
      const admin = asStaff(w.staff.clinic_admin, { clinic: w.south, role: 'clinic_admin' });
      await as(admin)
        .delete(`${awayOf(w.provider.id)}/${mine.body.id}`)
        .expect(403);
      await as(admin)
        .post(awayOf(w.provider.id))
        .send(away({ clinicId: w.south.id }))
        .expect(422);
      expect(await t.prisma.availabilityException.count({ where: { deletedAt: null } })).toBe(2);
    });
  });

  describe('another clinic group', () => {
    it('cannot see or change a provider, even as an admin with the right IDs', async () => {
      const theirs = await clinicGroup(t.make);
      const body = { clinicId: w.north.id, weekday: 1, blocks: [block('09:00', '12:00')] };
      await as(w.as.clinic_admin).put(hoursOf(w.provider.id)).send(body).expect(200);
      const away = {
        clinicId: w.north.id,
        startsAt: fromNow(24),
        endsAt: fromNow(32),
        reason: 'Away',
      };
      const made = await as(w.as.clinic_admin).post(awayOf(w.provider.id)).send(away).expect(201);

      // Signed in to the other group, with a role claimed at this group's clinic.
      const intruder = asStaff(theirs.staff.clinic_admin, {
        clinic: w.north,
        role: 'clinic_admin',
      });
      const notFound = async (response: { status: number; body: { code?: string } }) => {
        expect(response.status).toBe(404);
        expect(response.body.code).toMatch(/^(provider|clinic)-not-found$/);
      };
      await notFound(await as(intruder).get(`/api/v1/providers?clinicId=${w.north.id}`));
      await notFound(await as(intruder).get(hoursOf(w.provider.id)));
      await notFound(
        await as(intruder)
          .put(hoursOf(w.provider.id))
          .send({ ...body, blocks: [] }),
      );
      await notFound(await as(intruder).post(awayOf(w.provider.id)).send(away));
      await as(intruder)
        .delete(`${awayOf(w.provider.id)}/${made.body.id}`)
        .expect(404);
      // Their own provider cannot be given hours at this group's clinic either.
      await notFound(await as(intruder).put(hoursOf(theirs.provider.id)).send(body));

      const db = t.app.get(Database);
      await db.transaction(theirs.as.clinic_admin, async (tx) => {
        expect(await lockProvider(tx, theirs.group.id, w.provider.id)).toBeNull();
      });
      const still = await as(w.as.clinic_admin).get(hoursOf(w.provider.id)).expect(200);
      expect(still.body.blocks).toHaveLength(1);
      expect(still.body.exceptions).toHaveLength(1);
      const mine = await as(theirs.as.clinic_admin).get(hoursOf(theirs.provider.id)).expect(200);
      expect(mine.body).toEqual({ providerId: theirs.provider.id, blocks: [], exceptions: [] });
    });
  });
});
