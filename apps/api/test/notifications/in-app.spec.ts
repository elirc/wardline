import { randomUUID } from 'node:crypto';
import type { Notification, NotificationList } from '@wardline/contracts';
import { NotificationsService, type Audience, type Notice } from '../../src/modules/notifications';
import { systemContext } from '../../src/platform/context';
import { Database } from '../../src/platform/database';
import { startApp, type TenantContext, type TestApp } from '../app';
import { asStaff, clinicGroup, type World } from '../scheduling/world';

const NOTIFICATIONS = '/api/v1/notifications';

describe('in-app notifications', () => {
  let t: TestApp;
  let w: World;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext | null) => {
    caller = ctx;
    return t.http();
  };

  const notice = (more: Partial<Notice> = {}): Notice => ({
    kind: 'break-glass.opened',
    resource: { type: 'break-glass-grant', id: randomUUID() },
    key: randomUUID(),
    ...more,
  });
  /** Tells people as a consumer would: as the system, inside a transaction. */
  const tell = (to: Audience, what = notice(), clinicGroupId = w.group.id) => {
    const ctx = systemContext(clinicGroupId, 'test');
    return t.app
      .get(Database)
      .transaction(ctx, (tx) => t.app.get(NotificationsService).tell(ctx, tx, what, to));
  };
  const accountOf = (ctx: TenantContext) => (ctx.actor as { accountId: string }).accountId;
  const tellOne = (ctx: TenantContext, what = notice()) =>
    tell({ accountIds: [accountOf(ctx)] }, what, ctx.clinicGroupId);
  const list = async (ctx: TenantContext, query = '') => {
    const response = await as(ctx).get(`${NOTIFICATIONS}${query}`).expect(200);
    return response.body as NotificationList;
  };
  const read = (ctx: TenantContext, body: object) =>
    as(ctx).post(`${NOTIFICATIONS}/read`).send(body);
  const unreadOf = async (ctx: TenantContext) => (await list(ctx)).unread;

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await clinicGroup(t.make);
  });

  describe('GET /notifications', () => {
    it('asks somebody who is not signed in to sign in', async () => {
      await as(null).get(NOTIFICATIONS).expect(401);
      await as(null)
        .post(`${NOTIFICATIONS}/read`)
        .send({ ids: [randomUUID()] })
        .expect(401);
    });

    it.each([
      'physician',
      'nurse',
      'front_desk',
      'billing',
      'clinic_admin',
      'system_admin',
      'patient',
    ] as const)('shows %s what they were told, and nothing that others were told', async (role) => {
      const what = notice({ clinicId: w.north.id });
      await tellOne(w.as[role], what);
      const others = Object.values(w.as).filter((ctx) => ctx !== w.as[role]);
      for (const ctx of others) await tellOne(ctx);

      const body = await list(w.as[role]);

      expect(body).toMatchObject({
        unread: 1,
        nextCursor: null,
        items: [
          {
            kind: 'break-glass.opened',
            resource: what.resource,
            clinicId: w.north.id,
            readAt: null,
          },
        ],
      });
      expect(Object.keys(body.items[0]!).sort()).toEqual(
        ['clinicId', 'createdAt', 'id', 'kind', 'readAt', 'resource'].sort(),
      );
    });

    it('keeps the groups apart, also for an account that works in two of them', async () => {
      const other = await t.make.group();
      const here = w.as.system_admin;
      const there: TenantContext = { ...here, clinicGroupId: other.id };
      await tellOne(here);
      await tellOne(there);
      await tellOne(there);

      expect((await list(here)).items).toHaveLength(1);
      expect(await list(there)).toMatchObject({ unread: 2, items: [{}, {}] });
    });

    it('lists the newest first, in pages, with the whole unread count on each', async () => {
      const me = w.as.nurse;
      const keys = ['one', 'two', 'three', 'four', 'five'];
      for (const key of keys) await tellOne(me, notice({ key }));
      const keyOf = async ({ id }: Notification) =>
        (await t.prisma.notification.findUniqueOrThrow({ where: { id } })).sourceKey;

      const first = await list(me, '?limit=2');
      const second = await list(me, `?limit=2&cursor=${first.nextCursor}`);
      const third = await list(me, `?limit=2&cursor=${second.nextCursor}`);

      const seen = [...first.items, ...second.items, ...third.items];
      expect(await Promise.all(seen.map(keyOf))).toEqual([...keys].reverse());
      expect([first.unread, second.unread, third.unread]).toEqual([5, 5, 5]);
      expect(third.nextCursor).toBeNull();
    });

    it('refuses a cursor it did not make, and a caller that is no person', async () => {
      await as(w.as.nurse).get(`${NOTIFICATIONS}?cursor=nonsense`).expect(400);
      // Well formed, and not one of ours.
      const made = Buffer.from(JSON.stringify(['nope'])).toString('base64url');
      const answer = await as(w.as.nurse).get(`${NOTIFICATIONS}?cursor=${made}`).expect(400);
      expect(answer.body.code).toBe('invalid-cursor');
      const key: TenantContext = {
        clinicGroupId: w.group.id,
        actor: { kind: 'service', clientId: randomUUID(), permissions: ['clinic:read'] },
      };
      await as(key).get(NOTIFICATIONS).expect(403);
    });
  });

  describe('POST /notifications/read', () => {
    it('marks the ones named, once, and leaves the rest unread', async () => {
      const me = w.as.front_desk;
      for (let n = 0; n < 3; n += 1) await tellOne(me);
      const [newest, middle] = (await list(me)).items;

      const first = await read(me, { ids: [middle!.id] }).expect(200);
      expect(first.body).toEqual({ unread: 2 });
      const { readAt } = (await list(me)).items[1]!;
      expect(readAt).not.toBeNull();

      // A repeat changes nothing, not even the moment it was read.
      await read(me, { ids: [middle!.id, newest!.id] }).expect(200, { unread: 1 });
      expect((await list(me)).items.map((item) => item.readAt)).toEqual([
        expect.any(String),
        readAt,
        null,
      ]);
    });

    it('marks everything up to the newest the person saw, and nothing that came later', async () => {
      const me = w.as.physician;
      await tellOne(me);
      await tellOne(me);
      const [newestSeen] = (await list(me)).items;
      await tellOne(me);

      await read(me, { upTo: newestSeen!.id }).expect(200, { unread: 1 });

      expect((await list(me)).items.map((item) => item.readAt === null)).toEqual([
        true,
        false,
        false,
      ]);
    });

    it('changes nothing of another person, whichever way it is asked', async () => {
      const [me, colleague] = [w.as.nurse, w.as.physician];
      await tellOne(colleague);
      await tellOne(me);
      const theirs = (await list(colleague)).items[0]!;
      const mine = (await list(me)).items[0]!;

      await read(me, { ids: [theirs.id] }).expect(200, { unread: 1 });
      // Theirs is the older one, so "up to mine" would cover it if the caller were not checked.
      await read(me, { upTo: mine.id }).expect(200, { unread: 0 });

      expect(await unreadOf(colleague)).toBe(1);
    });

    it('changes nothing in another group', async () => {
      const other = await t.make.group();
      const here = w.as.system_admin;
      const there: TenantContext = { ...here, clinicGroupId: other.id };
      await tellOne(there);
      const theirs = (await list(there)).items[0]!;

      await read(here, { ids: [theirs.id] }).expect(200, { unread: 0 });

      expect(await unreadOf(there)).toBe(1);
    });

    it.each([
      {},
      { ids: [] },
      { ids: ['nope'] },
      { upTo: 'nope' },
      { ids: [randomUUID()], upTo: randomUUID() },
    ])('refuses %j', async (body) => {
      await read(w.as.nurse, body).expect(400);
    });
  });

  describe('telling people', () => {
    it('tells everybody whose role at the clinic carries the permission, and nobody else', async () => {
      const secondAdmin = await t.make.staff(w.group, [{ clinic: w.north, role: 'clinic_admin' }]);
      const southRole = { clinic: w.south, role: 'clinic_admin' as const };
      const southAdmin = await t.make.staff(w.group, [southRole]);

      const told = await tell(
        { permission: 'break-glass:review', clinicId: w.north.id },
        notice({ clinicId: w.north.id }),
      );

      expect(told).toBe(2);
      expect(await unreadOf(w.as.clinic_admin)).toBe(1);
      expect(await unreadOf(asStaff(secondAdmin, { clinic: w.north, role: 'clinic_admin' }))).toBe(
        1,
      );
      expect(await unreadOf(asStaff(southAdmin, southRole))).toBe(0);
      for (const role of ['physician', 'nurse', 'front_desk', 'billing'] as const) {
        expect(await unreadOf(w.as[role])).toBe(0);
      }
    });

    it('tells the holders in the whole group when the permission reaches the whole group', async () => {
      // A physician or a nurse may open break-glass anywhere in the group. No other role may.
      const southRole = { clinic: w.south, role: 'physician' as const };
      const southPhysician = await t.make.staff(w.group, [southRole]);
      const southDesk = await t.make.staff(w.group, [{ clinic: w.south, role: 'front_desk' }]);

      const told = await tell({ permission: 'break-glass:open', clinicId: w.north.id });

      expect(told).toBe(3);
      expect(await unreadOf(w.as.physician)).toBe(1);
      expect(await unreadOf(w.as.nurse)).toBe(1);
      expect(await unreadOf(asStaff(southPhysician, southRole))).toBe(1);
      const desk = asStaff(southDesk, { clinic: w.south, role: 'front_desk' });
      expect(await unreadOf(desk)).toBe(0);
      expect(await unreadOf(w.as.clinic_admin)).toBe(0);
    });

    it('leaves out a role that has ended or not begun, and somebody who has left', async () => {
      const role = { clinic: w.north, role: 'clinic_admin' as const };
      const [ended, later, left] = [
        await t.make.staff(w.group, [role]),
        await t.make.staff(w.group, [role]),
        await t.make.staff(w.group, [role]),
      ];
      const of = (person: typeof ended) => ({ staffMemberId: person.staffMember.id });
      await t.prisma.staffAssignment.updateMany({
        where: of(ended),
        data: { endsOn: new Date('2026-01-31') },
      });
      await t.prisma.staffAssignment.updateMany({
        where: of(later),
        data: { startsOn: new Date('2099-01-01') },
      });
      await t.prisma.staffMember.update({
        where: { id: left.staffMember.id },
        data: { status: 'left' },
      });

      const told = await tell({ permission: 'break-glass:review', clinicId: w.north.id });

      expect(told).toBe(1);
      expect(await unreadOf(w.as.clinic_admin)).toBe(1);
      for (const person of [ended, later, left]) {
        expect(await unreadOf(asStaff(person, role))).toBe(0);
      }
    });

    it('tells nobody in another group, and nobody for a clinic of another group', async () => {
      const other = await t.make.group();
      const far = await t.make.clinic(other);
      const role = { clinic: far, role: 'clinic_admin' as const };
      const farAdmin = await t.make.staff(other, [role]);
      const audience = { permission: 'break-glass:review' as const, clinicId: w.north.id };

      expect(await tell(audience)).toBe(1);
      expect(await tell({ ...audience, clinicId: far.id })).toBe(0);
      expect(await tell(audience, notice(), other.id)).toBe(0);

      expect(await unreadOf(asStaff(farAdmin, role))).toBe(0);
    });

    it('tells each person once about one thing, however often it is asked', async () => {
      const what = notice();
      const to = { accountIds: [accountOf(w.as.nurse), accountOf(w.as.nurse)] };

      expect(await tell(to, what)).toBe(1);
      expect(await tell(to, what)).toBe(0);
      expect(await tell({ accountIds: [accountOf(w.as.physician)] }, what)).toBe(1);

      expect(await unreadOf(w.as.nurse)).toBe(1);
    });

    it('keeps nothing when the work it belongs to fails', async () => {
      const ctx = systemContext(w.group.id, 'test');
      const work = t.app.get(Database).transaction(ctx, async (tx) => {
        const to = { accountIds: [accountOf(w.as.nurse)] };
        await t.app.get(NotificationsService).tell(ctx, tx, notice(), to);
        throw new Error('the rest failed');
      });
      await expect(work).rejects.toThrow('the rest failed');

      expect(await unreadOf(w.as.nurse)).toBe(0);
    });
  });
});
