import { randomUUID } from 'node:crypto';
import type { Response } from 'supertest';
import { startApp, type TenantContext, type TestApp } from '../app';
import { API, messagingWorld, trail, type MessagingWorld } from './world';

describe('who may reach a thread', () => {
  let t: TestApp;
  let w: MessagingWorld;
  let caller: TenantContext | null = null;
  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await messagingWorld(t, (ctx) => (caller = ctx));
  });

  const audits = (where: object = {}) =>
    t.prisma.auditEvent.findMany({ where, orderBy: { id: 'asc' } });
  const idsIn = (response: Response) =>
    (response.body.items as { id: string }[]).map((item) => item.id);
  /** The rows that hold what was said and what was seen, to show that nothing moved. */
  const stored = async () => ({
    threads: await t.prisma.messageThread.findMany({ orderBy: { id: 'asc' } }),
    messages: await t.prisma.message.findMany({ orderBy: { id: 'asc' } }),
    events: await t.prisma.outboxEvent.count(),
  });

  describe('as the matrix says', () => {
    let owner: TenantContext;
    let threadId: string;
    beforeEach(async () => {
      owner = w.portal(w.lovelace);
      threadId = await w.threadOf(w.lovelace, w.north, owner);
    });

    // docs/permissions-matrix.md: message:read and message:send, for all seven roles. The
    // answers are for the list, opening a thread, a message and closing it.
    const NO = [403, 403, 403, 403];
    it.each<[string, (w: MessagingWorld) => TenantContext, number[], number[]]>([
      ['physician', (w) => w.staff('physician'), [200, 200, 201, 200], NO],
      ['nurse', (w) => w.staff('nurse'), [200, 200, 201, 200], NO],
      ['front desk', (w) => w.staff('front_desk'), NO, NO],
      ['billing', (w) => w.staff('billing'), NO, NO],
      ['clinic admin', (w) => w.staff('clinic_admin'), NO, NO],
      ['system admin', (w) => w.operator(), NO, NO],
      ['patient', () => owner, NO, [200, 200, 201, 201]],
    ])('answers the %s', async (_, as, staffRoutes, portalRoutes) => {
      const ctx = as(w);
      const statuses = async (calls: (() => PromiseLike<Response>)[]) => {
        const answers: number[] = [];
        for (const call of calls) answers.push((await call()).status);
        return answers;
      };
      expect(
        await statuses([
          () => w.api.atClinic(ctx, w.north),
          () => w.api.read(ctx, threadId),
          () => w.api.answer(ctx, threadId),
          () => w.api.close(ctx, threadId),
        ]),
      ).toEqual(staffRoutes);

      const other = await w.threadOf(w.lovelace, w.north, owner);
      expect(
        await statuses([
          () => w.api.mine(ctx),
          () => w.api.open(ctx, other),
          () => w.api.write(ctx, other),
          () => w.api.start(ctx, w.north),
        ]),
      ).toEqual(portalRoutes);
      // Whoever was turned away left a trace, by the guard or by the service.
      const refusals = [...staffRoutes, ...portalRoutes].filter((status) => status === 403);
      expect(await audits({ outcome: 'denied' })).toHaveLength(refusals.length);
    });

    it('asks somebody who is not signed in to sign in', async () => {
      caller = null;
      await t.http().get(`${API}/portal/threads`).expect(401);
      await t.http().get(`${API}/portal/threads/${threadId}`).expect(401);
      await t.http().get(`${API}/threads/${threadId}`).expect(401);
    });
  });

  describe('one patient and the threads of another', () => {
    let own: string;
    /** King's thread: the same clinic group, and the same clinic as Lovelace. */
    let neighbours: string;
    /** Babbage's thread, in the other clinic group. */
    let foreign: string;
    let lovelace: TenantContext;
    beforeEach(async () => {
      lovelace = w.portal(w.lovelace);
      own = await w.threadOf(w.lovelace, w.north, lovelace);
      neighbours = await w.threadOf(w.both, w.north);
      foreign = await w.threadOf(w.foreign, w.elsewhere, w.foreignPortal);
      await w.api.answer(w.staff('nurse'), neighbours).expect(201);
    });

    it('lists only their own, and counts only their own', async () => {
      const mine = await w.api.mine(lovelace).expect(200);
      expect(idsIn(mine)).toEqual([own]);
      expect(mine.body.unread).toBe(0);
      const theirs = await w.api.mine(w.foreignPortal).expect(200);
      expect(idsIn(theirs)).toEqual([foreign]);
    });

    it.each<[string, (id: string) => PromiseLike<Response>]>([
      ['open it in the portal', (id) => w.api.open(lovelace, id)],
      ['write in it in the portal', (id) => w.api.write(lovelace, id)],
      ['open it as staff do', (id) => w.api.read(lovelace, id)],
      ['answer in it as staff do', (id) => w.api.answer(lovelace, id)],
      ['close it', (id) => w.api.close(lovelace, id)],
    ])('cannot %s, in the same group or in another', async (_, attempt) => {
      const before = await stored();
      const sameGroup = await attempt(neighbours);
      const otherGroup = await attempt(foreign);

      expect(sameGroup.status).toBe(403);
      // In another group it is not even said to exist, unless the route is not for patients.
      expect([403, 404]).toContain(otherGroup.status);
      for (const { text } of [sameGroup, otherGroup]) {
        for (const word of ['Zebrafinch', 'Quokka', 'Axolotl', w.both.id, w.foreign.id]) {
          expect(text).not.toContain(word);
        }
      }
      // Nothing was written, nothing was marked as read, and nobody was told anything.
      expect(await stored()).toEqual(before);
      const denied = await audits({ outcome: 'denied' });
      expect(denied).toHaveLength(2);
      expect(denied).toMatchObject([{ clinicGroupId: w.group.id }, { clinicGroupId: w.group.id }]);
    });

    it('is told apart from nothing only inside the own clinic group', async () => {
      const [sameGroup, otherGroup, nothing] = [
        await w.api.open(lovelace, neighbours),
        await w.api.open(lovelace, foreign),
        await w.api.open(lovelace, randomUUID()),
      ];
      expect(sameGroup.body.code).toBe('forbidden');
      expect([otherGroup.status, otherGroup.body.code]).toEqual([404, 'thread-not-found']);
      expect({ ...otherGroup.body, requestId: '' }).toEqual({ ...nothing.body, requestId: '' });

      // The refusal names King, whose thread it was. The other two name no patient.
      expect(await audits({ outcome: 'denied' })).toMatchObject([
        { action: 'message:read', patientId: w.both.id, actorKind: 'patient' },
        {
          action: 'message:read',
          resourceType: 'message-thread',
          resourceId: foreign,
          patientId: null,
        },
        { action: 'message:read', resourceType: 'message-thread', patientId: null },
      ]);
    });

    it('cannot name another patient in what it sends', async () => {
      const smuggled = { patientId: w.both.id, senderAccountId: randomUUID(), sender: 'care_team' };
      const started = await w.api.start(lovelace, w.north, smuggled).expect(201);
      expect(started.body.patientId).toBe(w.lovelace.id);
      caller = lovelace;
      const sent = await t
        .http()
        .post(`${API}/portal/threads/${own}/messages`)
        .send({ body: 'Hello', threadId: neighbours, ...smuggled })
        .expect(201);
      expect(sent.body.from).toBe('patient');
      const listed = await w.api.mine(lovelace, `?patientId=${w.both.id}&clinicId=${w.south.id}`);
      expect(idsIn(listed).sort()).toEqual([own, started.body.id].sort());

      const kings = await t.prisma.messageThread.findMany({ where: { patientId: w.both.id } });
      expect(kings).toMatchObject([{ id: neighbours, fromPatient: 1, fromCareTeam: 1 }]);
    });

    it('cannot use a session of this group for a patient of another', async () => {
      // The same patient ID, in a session that belongs to our group.
      const crossed = w.portal(w.foreign);
      await w.api.mine(crossed).expect(404);
      await w.api.open(crossed, foreign).expect(404);
      await w.api.start(crossed, w.elsewhere).expect(404);
      await w.api.start(crossed, w.north).expect(404);
      expect(await t.prisma.messageThread.count()).toBe(3);
    });

    it('leaves the other patient’s thread as it was after every attempt', async () => {
      const before = await t.prisma.messageThread.findUniqueOrThrow({ where: { id: neighbours } });
      for (const id of [neighbours, foreign]) {
        await w.api.open(lovelace, id);
        await w.api.write(lovelace, id);
        await w.api.read(lovelace, id);
        await w.api.answer(lovelace, id);
        await w.api.close(lovelace, id);
      }
      expect(before).toMatchObject({ seenByPatient: 0, status: 'open' });
      expect(await t.prisma.messageThread.findUniqueOrThrow({ where: { id: neighbours } })).toEqual(
        before,
      );
      // King still has the nurse's answer waiting, unread.
      const kings = await w.api.mine(w.portal(w.both)).expect(200);
      expect(kings.body).toMatchObject({ unread: 1, items: [{ id: neighbours, unread: 1 }] });
      const written = await trail(t);
      for (const word of ['Zebrafinch', 'Quokka', 'Axolotl']) expect(written).not.toContain(word);
    });
  });

  describe('staff and the clinic of a thread', () => {
    let atNorth: string;
    let kingAtNorth: string;
    let atSouth: string;
    beforeEach(async () => {
      atNorth = await w.threadOf(w.lovelace, w.north);
      kingAtNorth = await w.threadOf(w.both, w.north);
      atSouth = await w.threadOf(w.byron, w.south);
    });

    it('shows a clinic’s threads to its physicians and nurses, and no others', async () => {
      const north = await w.api.atClinic(w.staff('physician', w.north), w.north).expect(200);
      expect(idsIn(north)).toEqual([kingAtNorth, atNorth]);
      const south = await w.api.atClinic(w.staff('nurse', w.south), w.south).expect(200);
      expect(idsIn(south)).toEqual([atSouth]);
    });

    it('refuses the list of a clinic where the person holds no such role', async () => {
      const nurse = w.staff('nurse', w.south);
      for (const clinic of [w.north, w.elsewhere, { id: randomUUID() }]) {
        const { body } = await w.api.atClinic(nurse, clinic).expect(403);
        expect(body.items).toBeUndefined();
      }
      expect(await audits({ outcome: 'denied' })).toMatchObject([
        { action: 'message:read', resourceType: 'message-thread', clinicId: w.north.id },
        { action: 'message:read', clinicId: w.elsewhere.id, clinicGroupId: w.group.id },
        { action: 'message:read' },
      ]);
    });

    it('refuses a thread of another clinic, and records it with the patient', async () => {
      const nurse = w.staff('nurse', w.south);
      const before = await stored();
      await w.api.read(nurse, atNorth).expect(403);
      await w.api.answer(nurse, atNorth).expect(403);
      await w.api.close(nurse, atNorth).expect(403);
      expect(await stored()).toEqual(before);
      const about = { resourceId: w.lovelace.id, patientId: w.lovelace.id, outcome: 'denied' };
      expect(await audits({ outcome: 'denied' })).toMatchObject([
        { ...about, action: 'message:read' },
        { ...about, action: 'message:send' },
        { ...about, action: 'message:send' },
      ]);
    });

    it('does not let a patient’s other clinic open the thread', async () => {
      // King is registered at South too, so a nurse there reaches the patient. The thread is
      // with the care team at North.
      const nurse = w.staff('nurse', w.south);
      const before = await stored();
      await w.api.read(nurse, kingAtNorth).expect(403);
      await w.api.answer(nurse, kingAtNorth).expect(403);
      await w.api.close(nurse, kingAtNorth).expect(403);
      expect(await stored()).toEqual(before);
      expect(await audits({ outcome: 'denied' })).toMatchObject([
        {
          action: 'message:read',
          resourceType: 'message-thread',
          resourceId: kingAtNorth,
          patientId: w.both.id,
          clinicId: w.north.id,
        },
        { action: 'message:send', resourceId: kingAtNorth, clinicId: w.north.id },
        { action: 'message:send', resourceId: kingAtNorth, clinicId: w.north.id },
      ]);
    });

    it('counts each role only at its own clinic', async () => {
      const mixed = w.staff('front_desk', w.north);
      Object.assign(mixed.actor, {
        clinicRoles: [
          { clinicId: w.north.id, role: 'front_desk' },
          { clinicId: w.south.id, role: 'nurse' },
        ],
      });
      await w.api.atClinic(mixed, w.north).expect(403);
      await w.api.read(mixed, atNorth).expect(403);
      await w.api.read(mixed, kingAtNorth).expect(403);
      await w.api.read(mixed, atSouth).expect(200);
    });

    it('keeps another clinic group out, and does not say what exists', async () => {
      const before = await stored();
      const answers = [
        await w.api.read(w.outsider, atNorth),
        await w.api.answer(w.outsider, atNorth),
        await w.api.close(w.outsider, atNorth),
        await w.api.read(w.outsider, randomUUID()),
      ];
      expect(answers.map(({ status, body }) => [status, body.code])).toEqual(
        answers.map(() => [404, 'thread-not-found']),
      );
      await w.api.atClinic(w.outsider, w.north).expect(403);
      expect(await stored()).toEqual(before);
      // Recorded where the caller is, with the ID that was asked for.
      const denied = await audits({ outcome: 'denied' });
      expect(denied).toHaveLength(5);
      for (const row of denied) {
        expect(row).toMatchObject({ clinicGroupId: w.otherGroup.id, patientId: null });
      }
    });
  });
});
