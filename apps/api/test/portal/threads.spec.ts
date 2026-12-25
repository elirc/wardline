import { MAX_THREAD_MESSAGES, MESSAGES_NOTICE } from '@wardline/contracts';
import { startApp, type TenantContext, type TestApp } from '../app';
import { BODY, messagingWorld, REPLY, SUBJECT, trail, type MessagingWorld } from './world';

describe('messages with the care team', () => {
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
  const events = () => t.prisma.outboxEvent.findMany({ orderBy: { id: 'asc' } });
  const accountOf = (ctx: TenantContext) => ('accountId' in ctx.actor ? ctx.actor.accountId : '');

  describe('starting a thread', () => {
    it('opens it at a clinic of the patient, with the first message', async () => {
      const patient = w.portal(w.lovelace);
      const { body } = await w.api.start(patient, w.north).expect(201);

      expect(body).toMatchObject({
        patientId: w.lovelace.id,
        clinicId: w.north.id,
        subject: SUBJECT,
        status: 'open',
        closedAt: null,
        messageCount: 1,
        unread: 0,
        messages: [{ from: 'patient', body: BODY }],
      });
      expect(body.lastMessageAt).toBe(body.messages[0].sentAt);
      expect(await t.prisma.message.findMany()).toMatchObject([
        { threadId: body.id, position: 1, sender: 'patient', senderAccountId: accountOf(patient) },
      ]);
    });

    it('publishes one event that names rows and says nothing', async () => {
      const { body } = await w.api.start(w.portal(w.lovelace), w.north).expect(201);
      const [event, ...more] = await events();
      expect(more).toEqual([]);
      expect(event).toMatchObject({ type: 'message.sent', clinicGroupId: w.group.id });
      expect(event?.payload).toEqual({
        threadId: body.id,
        messageId: body.messages[0].id,
        patientId: w.lovelace.id,
        clinicId: w.north.id,
        from: 'patient',
      });
    });

    it('is recorded with the patient as the actor', async () => {
      const patient = w.portal(w.lovelace);
      const { body } = await w.api.start(patient, w.north).expect(201);
      expect(await audits({ action: 'message:send' })).toMatchObject([
        {
          actorKind: 'patient',
          actorAccountId: accountOf(patient),
          resourceType: 'message-thread',
          resourceId: body.id,
          patientId: w.lovelace.id,
          clinicId: w.north.id,
          outcome: 'allowed',
        },
      ]);
      // Records was asked where the patient is registered, and showed no field group.
      expect(await audits({ action: 'patient:read' })).toMatchObject([
        { patientId: w.lovelace.id, fieldGroups: [], outcome: 'allowed' },
      ]);
    });

    it('refuses a clinic where the patient is not registered, in any group', async () => {
      for (const clinic of [w.south, w.elsewhere]) {
        const { body } = await w.api.start(w.portal(w.lovelace), clinic).expect(422);
        expect(body.code).toBe('patient-not-at-clinic');
      }
      expect(await t.prisma.messageThread.count()).toBe(0);
      expect(await events()).toEqual([]);
    });

    it.each([
      ['no subject', { subject: '   ' }],
      ['no text', { body: '' }],
      ['a subject that is too long', { subject: 'x'.repeat(121) }],
      ['a text that is too long', { body: `${BODY} ${'x'.repeat(2000)}` }],
    ])('refuses %s without repeating what was sent', async (_, change) => {
      const response = await w.api.start(w.portal(w.lovelace), w.north, change).expect(400);
      expect(response.body.code).toBe('invalid-request');
      expect(response.text).not.toContain('Quokka');
      expect(response.text).not.toContain('xxx');
      expect(await t.prisma.messageThread.count()).toBe(0);
    });
  });

  describe('a conversation', () => {
    let threadId: string;
    let patient: TenantContext;
    let nurse: TenantContext;
    beforeEach(async () => {
      patient = w.portal(w.lovelace);
      nurse = w.staff('nurse');
      threadId = await w.threadOf(w.lovelace, w.north, patient);
    });

    it('goes back and forth, in the order it was written', async () => {
      await w.api.answer(nurse, threadId).expect(201);
      const sent = await w.api.write(patient, threadId, 'Thank you').expect(201);
      expect(sent.body).toMatchObject({ from: 'patient', body: 'Thank you' });

      const expected = [
        { from: 'patient', body: BODY },
        { from: 'care_team', body: REPLY },
        { from: 'patient', body: 'Thank you' },
      ];
      const forPatient = await w.api.open(patient, threadId).expect(200);
      const forNurse = await w.api.read(w.staff('physician'), threadId).expect(200);
      expect(forPatient.body.messages).toMatchObject(expected);
      expect(forNurse.body.messages).toEqual(forPatient.body.messages);
      expect(forNurse.body).toMatchObject({ messageCount: 3, status: 'open' });
      const positions = await t.prisma.message.findMany({ orderBy: { position: 'asc' } });
      expect(positions.map((message) => message.position)).toEqual([1, 2, 3]);
    });

    it('counts for each side what the other wrote and it has not opened', async () => {
      const unreadOf = async (list: PromiseLike<{ body: unknown }>) => {
        const { items, unread } = (await list).body as {
          items: { id: string; unread: number }[];
          unread: number;
        };
        return [items.find((item) => item.id === threadId)?.unread, unread];
      };
      expect(await unreadOf(w.api.atClinic(nurse, w.north))).toEqual([1, 1]);
      expect(await unreadOf(w.api.mine(patient))).toEqual([0, 0]);

      // Somebody on the care team opens it, and it is read for all of them.
      expect((await w.api.read(nurse, threadId).expect(200)).body.unread).toBe(0);
      expect(await unreadOf(w.api.atClinic(w.staff('physician'), w.north))).toEqual([0, 0]);

      await w.api.answer(nurse, threadId).expect(201);
      await w.api.answer(nurse, threadId, 'One more thing').expect(201);
      expect(await unreadOf(w.api.mine(patient))).toEqual([2, 2]);
      // Writing is not reading, and the list does not mark anything as read.
      await w.api.write(patient, threadId).expect(201);
      expect(await unreadOf(w.api.mine(patient))).toEqual([2, 2]);
      expect(await unreadOf(w.api.atClinic(nurse, w.north))).toEqual([1, 1]);

      await w.api.open(patient, threadId).expect(200);
      expect(await unreadOf(w.api.mine(patient))).toEqual([0, 0]);
      expect(await unreadOf(w.api.atClinic(nurse, w.north))).toEqual([1, 1]);
    });

    it('adds up what is unread in every thread, beyond the page', async () => {
      await w.threadOf(w.lovelace, w.north, patient);
      await w.threadOf(w.both, w.north);
      const { body } = await w.api.atClinic(nurse, w.north, '&limit=1').expect(200);
      expect(body.items).toHaveLength(1);
      expect(body.unread).toBe(3);
    });

    it('publishes an event for each message, from whichever side', async () => {
      const { body } = await w.api.answer(nurse, threadId).expect(201);
      const sent = await events();
      expect(sent.map((event) => event.type)).toEqual(['message.sent', 'message.sent']);
      expect(sent[1]?.payload).toEqual({
        threadId,
        messageId: body.id,
        patientId: w.lovelace.id,
        clinicId: w.north.id,
        from: 'care_team',
      });
      // Reading tells nobody.
      await w.api.open(patient, threadId).expect(200);
      expect(await events()).toHaveLength(2);
    });

    it('writes an audit entry whenever staff read a thread, and when the patient does', async () => {
      await w.api.read(nurse, threadId).expect(200);
      await w.api.open(patient, threadId).expect(200);
      const about = {
        action: 'message:read',
        resourceType: 'message-thread',
        resourceId: threadId,
        patientId: w.lovelace.id,
        clinicId: w.north.id,
        outcome: 'allowed',
      };
      expect(await audits({ action: 'message:read' })).toMatchObject([
        { ...about, actorKind: 'staff', actorAccountId: accountOf(nurse), actorRoles: ['nurse'] },
        { ...about, actorKind: 'patient', actorAccountId: accountOf(patient) },
      ]);
    });

    it('records a list with the threads it showed', async () => {
      const second = await w.threadOf(w.both, w.north);
      await w.api.atClinic(nurse, w.north).expect(200);
      await w.api.mine(patient).expect(200);
      expect(await audits({ action: 'message:read' })).toMatchObject([
        { actorKind: 'staff', resourceIds: [second, threadId], clinicId: w.north.id },
        { actorKind: 'patient', resourceIds: [threadId], patientId: w.lovelace.id },
      ]);
    });

    it('keeps what was written out of the audit log and the events', async () => {
      await w.api.answer(nurse, threadId).expect(201);
      await w.api.read(nurse, threadId).expect(200);
      await w.api.open(patient, threadId).expect(200);
      await w.api.mine(patient).expect(200);
      await w.api.atClinic(nurse, w.north).expect(200);
      await w.api.close(nurse, threadId).expect(200);
      // Refusals are written down too.
      await w.api.write(patient, threadId).expect(409);
      await w.api.read(w.staff('nurse', w.south), threadId).expect(403);

      const written = await trail(t);
      for (const word of ['Zebrafinch', 'Quokka', 'Axolotl']) expect(written).not.toContain(word);
      expect(written).toContain(threadId);
    });

    it('gives each of several messages sent at once a place of its own', async () => {
      // One caller, because the stand-in for sign-in holds one at a time.
      const texts = Array.from({ length: 8 }, (_, index) => `Message ${index}`);
      caller = patient;
      const responses = await Promise.all(
        texts.map((body) =>
          t.http().post(`/api/v1/portal/threads/${threadId}/messages`).send({ body }),
        ),
      );
      expect(responses.map((response) => response.status)).toEqual(texts.map(() => 201));

      const rows = await t.prisma.message.findMany({ orderBy: { position: 'asc' } });
      expect(rows.map((row) => row.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(rows.map((row) => row.body).sort()).toEqual([BODY, ...texts].sort());
      const moments = rows.map((row) => row.sentAt.getTime());
      expect(moments).toEqual([...moments].sort((a, b) => a - b));
      const thread = await t.prisma.messageThread.findUniqueOrThrow({ where: { id: threadId } });
      expect(thread).toMatchObject({
        fromPatient: 9,
        fromCareTeam: 0,
        lastMessageAt: rows[8]?.sentAt,
      });
      expect(await events()).toHaveLength(9);
    });

    it('takes no more than a thread may hold, and keeps the count as it was', async () => {
      await t.prisma.messageThread.update({
        where: { id: threadId },
        data: { fromPatient: MAX_THREAD_MESSAGES },
      });
      expect((await w.api.write(patient, threadId).expect(409)).body.code).toBe('thread-full');
      expect((await w.api.answer(nurse, threadId).expect(409)).body.code).toBe('thread-full');
      const thread = await t.prisma.messageThread.findUniqueOrThrow({ where: { id: threadId } });
      expect(thread).toMatchObject({ fromPatient: MAX_THREAD_MESSAGES, fromCareTeam: 0 });
      expect(await t.prisma.message.count()).toBe(1);
    });

    describe('once the care team closed it', () => {
      it('says so, and records who closed it under a name of its own', async () => {
        const { body } = await w.api.close(nurse, threadId).expect(200);
        expect(body).toMatchObject({ id: threadId, status: 'closed', messageCount: 1 });
        expect(Date.parse(body.closedAt)).not.toBeNaN();
        expect(await audits({ action: 'message-thread:close' })).toMatchObject([
          {
            actorAccountId: accountOf(nurse),
            resourceType: 'message-thread',
            resourceId: threadId,
            patientId: w.lovelace.id,
            clinicId: w.north.id,
          },
        ]);
        const row = await t.prisma.messageThread.findUniqueOrThrow({ where: { id: threadId } });
        expect(row.closedByAccountId).toBe(accountOf(nurse));
      });

      it('takes no more messages from either side, and cannot be closed twice', async () => {
        await w.api.close(nurse, threadId).expect(200);
        const refused = [
          await w.api.write(patient, threadId),
          await w.api.answer(nurse, threadId),
          await w.api.close(nurse, threadId),
        ];
        expect(refused.map(({ status, body }) => [status, body.code])).toEqual(
          refused.map(() => [409, 'thread-closed']),
        );
        expect(await t.prisma.message.count()).toBe(1);
        expect(await events()).toHaveLength(1);
        expect(await audits({ action: 'message-thread:close' })).toHaveLength(1);
      });

      it('can still be read, and found by its status', async () => {
        const open = await w.threadOf(w.lovelace, w.north, patient);
        await w.api.close(nurse, threadId).expect(200);
        expect((await w.api.open(patient, threadId).expect(200)).body.status).toBe('closed');
        const idsOf = async (query: string) => {
          const { body } = await w.api.atClinic(nurse, w.north, query).expect(200);
          return (body.items as { id: string }[]).map((item) => item.id);
        };
        expect(await idsOf('&status=closed')).toEqual([threadId]);
        expect(await idsOf('&status=open')).toEqual([open]);
        expect(await idsOf('')).toEqual([open, threadId]);
      });

      it('is not for patients to close', async () => {
        await w.api.close(patient, threadId).expect(403);
        const row = await t.prisma.messageThread.findUniqueOrThrow({ where: { id: threadId } });
        expect(row.status).toBe('open');
      });
    });
  });

  describe('the list of threads', () => {
    it('puts the newest activity first and continues from a cursor', async () => {
      const patient = w.portal(w.both);
      const first = await w.threadOf(w.both, w.north, patient);
      const second = await w.threadOf(w.both, w.south, patient);
      const third = await w.threadOf(w.both, w.north, patient);
      await w.api.write(patient, first).expect(201);

      const pageOne = await w.api.mine(patient, '?limit=2').expect(200);
      expect(pageOne.body.items.map((item: { id: string }) => item.id)).toEqual([first, third]);
      const pageTwo = await w.api
        .mine(patient, `?limit=2&cursor=${pageOne.body.nextCursor}`)
        .expect(200);
      expect(pageTwo.body.items.map((item: { id: string }) => item.id)).toEqual([second]);
      expect(pageTwo.body.nextCursor).toBeNull();
    });

    it('refuses a cursor it did not hand out', async () => {
      const cursor = Buffer.from(JSON.stringify(['yesterday', 'x'])).toString('base64url');
      const mine = await w.api.mine(w.portal(w.lovelace), `?cursor=${cursor}`).expect(400);
      const theirs = await w.api
        .atClinic(w.staff('nurse'), w.north, `&cursor=${cursor}`)
        .expect(400);
      expect([mine.body.code, theirs.body.code]).toEqual(['invalid-cursor', 'invalid-cursor']);
    });

    it('needs a clinic when staff ask', async () => {
      caller = w.staff('nurse');
      await t.http().get('/api/v1/threads').expect(400);
    });
  });

  it('has one sentence for the screens, and it is not advice', () => {
    expect(MESSAGES_NOTICE).toBe('Messages are not for emergencies.');
  });
});
