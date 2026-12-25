import { randomUUID } from 'node:crypto';
import type { Prisma } from '@wardline/db';
import { AuditPartitionsJob } from '../../src/modules/privacy';
import { Database } from '../../src/platform/database';
import { startApp, type TenantContext, type TestApp } from '../app';
import { makeWorld, type World } from '../patients/world';

const AUDIT_EVENTS = '/api/v1/audit-events';
const BREAK_GLASS = '/api/v1/break-glass';
const DAY_MS = 86_400_000;
const REASON = 'Brought in unconscious, no relative present';

const accountOf = (ctx: TenantContext | null) =>
  ctx && 'accountId' in ctx.actor ? ctx.actor.accountId : '';
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

type Role = [name: string, as: (w: World) => TenantContext, allowed: boolean];
// docs/permissions-matrix.md, for all seven roles. Everybody works at North.
const rolesWith = (...allowed: string[]): Role[] =>
  (
    [
      ['physician', (w) => w.staff('physician')],
      ['nurse', (w) => w.staff('nurse')],
      ['front desk', (w) => w.staff('front_desk')],
      ['billing', (w) => w.staff('billing')],
      ['clinic admin', (w) => w.staff('clinic_admin')],
      ['system admin', (w) => w.operator()],
      ['patient', (w) => w.portal(w.lovelace)],
    ] as [string, (w: World) => TenantContext][]
  ).map(([name, as]) => [name, as, allowed.includes(name)]);

describe('oversight: audit search, grant review and audit partitions', () => {
  let t: TestApp;
  let w: World;
  let caller: TenantContext | null = null;
  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await makeWorld(t);
    caller = null;
  });

  const audits = (action: string) =>
    t.prisma.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } });

  describe('searching the audit log', () => {
    const search = (query: Record<string, string | number>) =>
      t.http().get(AUDIT_EVENTS).query(query);
    /** An entry written straight to the log, as if a nurse at North had read a record. */
    const entry = (more: Partial<Prisma.AuditEventUncheckedCreateInput> = {}) =>
      t.prisma.auditEvent.create({
        data: {
          clinicGroupId: w.group.id,
          actorAccountId: randomUUID(),
          actorKind: 'staff',
          actorRoles: ['nurse'],
          clinicId: w.north.id,
          patientId: w.lovelace.id,
          action: 'patient:read',
          resourceType: 'patient',
          resourceId: w.lovelace.id,
          fieldGroups: ['identity'],
          requestId: 'seeded',
          occurredAt: daysAgo(1),
          ...more,
        },
      });
    const idsOf = (body: { items: { id: string }[] }) => body.items.map((item) => item.id);

    it.each(rolesWith('clinic admin', 'system admin'))(
      'answers the %s as the matrix says',
      async (_, as, allowed) => {
        const seeded = await entry();
        caller = as(w);
        const aboutPatient = await search({ patientId: w.lovelace.id });
        const byActor = await search({ actorId: seeded.actorAccountId! });

        expect([aboutPatient.status, byActor.status]).toEqual(allowed ? [200, 200] : [403, 403]);
        if (allowed) {
          expect(idsOf(aboutPatient.body)).toEqual([seeded.id]);
          expect(idsOf(byActor.body)).toEqual([seeded.id]);
        }
        const searches = await audits('audit-event:search');
        expect(searches).toHaveLength(2);
        for (const row of searches) expect(row.outcome).toBe(allowed ? 'allowed' : 'denied');
      },
    );

    it('is for an admin of the patient’s clinic, and stays inside the clinic group', async () => {
      await entry();
      const foreign = await entry({
        clinicGroupId: w.otherGroup.id,
        clinicId: null,
        patientId: w.foreign.id,
      });

      caller = w.staff('clinic_admin', w.south);
      await search({ patientId: w.lovelace.id }).expect(403);
      await search({ patientId: w.foreign.id }).expect(404);
      await search({ patientId: randomUUID() }).expect(404);
      // A patient of both clinics is theirs to ask about.
      await search({ patientId: w.both.id }).expect(200);

      for (const admin of [w.staff('clinic_admin'), w.operator()]) {
        caller = admin;
        await search({ patientId: w.foreign.id }).expect(404);
        const { body } = await search({ actorId: foreign.actorAccountId! }).expect(200);
        expect(body.items).toEqual([]);
        caller = { ...admin, clinicGroupId: w.otherGroup.id };
        await search({ patientId: w.lovelace.id }).expect(404);
      }
      const refused = await t.prisma.auditEvent.findMany({
        where: { action: 'audit-event:search', outcome: 'denied' },
      });
      expect(refused.filter((row) => row.patientId !== null)).toMatchObject([
        { patientId: w.lovelace.id, clinicGroupId: w.group.id },
      ]);
    });

    it('lists what happened to a patient, newest first, with IDs and no names', async () => {
      const grantId = randomUUID();
      const old = await entry({ occurredAt: daysAgo(3) });
      const refused = await entry({
        occurredAt: daysAgo(2),
        clinicId: null,
        action: 'visit-note:read',
        outcome: 'denied',
        breakGlassGrantId: grantId,
      });
      const recent = await entry({ occurredAt: daysAgo(1), clinicId: w.south.id });
      await entry({ patientId: w.byron.id, resourceId: w.byron.id });

      caller = w.operator();
      const { body } = await search({ patientId: w.lovelace.id }).expect(200);
      expect(idsOf(body)).toEqual([recent.id, refused.id, old.id]);
      expect(body.nextCursor).toBeNull();
      expect(body.items[1]).toEqual({
        id: refused.id,
        occurredAt: refused.occurredAt.toISOString(),
        actorAccountId: refused.actorAccountId,
        actorKind: 'staff',
        actorRoles: ['nurse'],
        clinicId: null,
        patientId: w.lovelace.id,
        action: 'visit-note:read',
        resourceType: 'patient',
        resourceId: w.lovelace.id,
        resourceIds: [],
        fieldGroups: ['identity'],
        breakGlassGrantId: grantId,
        consentId: null,
        outcome: 'denied',
        requestId: 'seeded',
        detail: null,
      });
      // System admins see patients by ID only, and so does everybody else here.
      expect(JSON.stringify(body)).not.toMatch(/Lovelace|Countess|1985/);

      // An admin of one of her clinics sees the same, what happened at South included.
      caller = w.staff('clinic_admin');
      const forAdmin = await search({ patientId: w.lovelace.id, outcome: 'allowed' }).expect(200);
      expect(idsOf(forAdmin.body).slice(-2)).toEqual([recent.id, old.id]);
    });

    it('records each search, and shows it to whoever searches next', async () => {
      const actorId = randomUUID();
      caller = w.operator();
      await search({ patientId: w.lovelace.id }).expect(200);
      await search({ actorId }).expect(200);
      expect(await audits('audit-event:search')).toMatchObject([
        {
          actorAccountId: accountOf(caller),
          actorRoles: ['system_admin'],
          resourceType: 'patient',
          resourceId: w.lovelace.id,
          patientId: w.lovelace.id,
          resourceIds: [],
          outcome: 'allowed',
        },
        { resourceType: 'account', resourceId: actorId, patientId: null, outcome: 'allowed' },
      ]);

      const admin = w.staff('clinic_admin');
      caller = admin;
      const { body } = await search({ patientId: w.lovelace.id }).expect(200);
      expect(body.items).toMatchObject([
        { action: 'audit-event:search', actorRoles: ['system_admin'] },
      ]);
      expect((await audits('audit-event:search')).at(-1)).toMatchObject({
        actorAccountId: accountOf(admin),
        clinicId: w.north.id,
      });
    });

    it('shows a clinic admin what an account did at their clinics, and a system admin all of it', async () => {
      const actorAccountId = randomUUID();
      const atNorth = await entry({ actorAccountId, occurredAt: daysAgo(3) });
      const atSouth = await entry({ actorAccountId, occurredAt: daysAgo(2), clinicId: w.south.id });
      const nowhere = await entry({ actorAccountId, occurredAt: daysAgo(1), clinicId: null });
      await entry();
      await entry({ actorAccountId, clinicGroupId: w.otherGroup.id, clinicId: null });
      // What a change did is in `detail`, for the actions that have one.
      const detail = { change: 'given', role: 'nurse', clinicId: w.north.id };
      const change = await entry({
        actorAccountId,
        occurredAt: daysAgo(4),
        patientId: null,
        action: 'staff:manage',
        resourceType: 'staff-member',
        detail,
      });

      caller = w.operator();
      const all = await search({ actorId: actorAccountId }).expect(200);
      expect(idsOf(all.body)).toEqual([nowhere.id, atSouth.id, atNorth.id, change.id]);
      expect(all.body.items[3]).toMatchObject({ action: 'staff:manage', patientId: null, detail });

      caller = w.staff('clinic_admin');
      const north = await search({ actorId: actorAccountId }).expect(200);
      expect(idsOf(north.body)).toEqual([atNorth.id, change.id]);
      caller = w.staff('clinic_admin', w.south);
      const south = await search({ actorId: actorAccountId }).expect(200);
      expect(idsOf(south.body)).toEqual([atSouth.id]);
    });

    it('pages with a cursor, also through entries of the same moment', async () => {
      const moment = daysAgo(2);
      const rows = [
        await entry({ occurredAt: daysAgo(3) }),
        await entry({ occurredAt: moment }),
        await entry({ occurredAt: moment }),
        await entry({ occurredAt: moment }),
        await entry({ occurredAt: daysAgo(1) }),
      ];
      const expected = [
        rows[4],
        ...[rows[1], rows[2], rows[3]].sort((a, b) => (a!.id < b!.id ? 1 : -1)),
        rows[0],
      ].map((row) => row!.id);
      caller = w.operator();
      const to = new Date(Date.now() - 60_000).toISOString();
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query: Record<string, string | number> = { patientId: w.lovelace.id, to, limit: 2 };
        if (cursor) query.cursor = cursor;
        const answer = await search(query).expect(200);
        const page = answer.body as { items: { id: string }[]; nextCursor: string | null };
        expect(page.items.length).toBeLessThanOrEqual(2);
        seen.push(...idsOf(page));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen).toEqual(expected);

      for (const bad of ['nonsense', Buffer.from('["today","x"]').toString('base64url')]) {
        const { body } = await search({ patientId: w.lovelace.id, cursor: bad }).expect(400);
        expect(body.code).toBe('invalid-cursor');
      }
    });

    it('covers 30 days unless told otherwise, and never more than 92', async () => {
      const recent = await entry({ occurredAt: daysAgo(29) });
      const older = await entry({ occurredAt: daysAgo(40) });
      const oldest = await entry({ occurredAt: daysAgo(200) });
      caller = w.operator();
      const patientId = w.lovelace.id;
      const iso = (days: number) => daysAgo(days).toISOString();

      expect(idsOf((await search({ patientId, to: iso(1) }).expect(200)).body)).toEqual([
        recent.id,
      ]);
      const wider = await search({ patientId, from: iso(92), to: iso(1) }).expect(200);
      expect(idsOf(wider.body)).toEqual([recent.id, older.id]);
      // `from` is included and `to` is not.
      const exact = { from: older.occurredAt.toISOString(), to: recent.occurredAt.toISOString() };
      expect(idsOf((await search({ patientId, ...exact }).expect(200)).body)).toEqual([older.id]);
      const past = await search({ patientId, from: iso(230), to: iso(180) }).expect(200);
      expect(idsOf(past.body)).toEqual([oldest.id]);

      for (const query of [
        { patientId, from: iso(93) },
        { patientId, from: iso(200), to: iso(100) },
        { patientId, from: iso(1), to: iso(2) },
        { patientId, ...exact, to: exact.from },
        { patientId, from: 'yesterday' },
        { patientId, outcome: 'maybe' },
        { patientId, actorId: randomUUID() },
        {},
        { actorId: 'somebody' },
      ]) {
        const { body } = await search(query as Record<string, string>).expect(400);
        expect(body.code).toBe('invalid-request');
      }
    });
  });

  describe('reviewing break-glass grants', () => {
    const list = (query: Record<string, string | number> = {}) =>
      t.http().get(BREAK_GLASS).query(query);
    const review = (grantId: string, body: object = { outcome: 'justified' }) =>
      t.http().post(`${BREAK_GLASS}/${grantId}/review`).send(body);
    /** A nurse of North opens Byron's record. Byron is registered at South only. */
    const openGrant = async (as: TenantContext = w.staff('nurse'), patient = w.byron) => {
      caller = as;
      const { body } = await t
        .http()
        .post(BREAK_GLASS)
        .send({ patientId: patient.id, reasonCode: 'emergency', reasonText: REASON })
        .expect(201);
      return body.id as string;
    };
    const southAdmin = () => w.staff('clinic_admin', w.south);

    it('keeps the patient’s clinics on the grant, and names them in the event', async () => {
      const first = await openGrant();
      const second = await openGrant(w.staff('physician', w.south), w.lovelace);
      const rows = await t.prisma.breakGlassGrant.findMany({ orderBy: { id: 'asc' } });
      expect(rows).toMatchObject([
        { id: first, reviewClinicIds: [w.south.id], reviewedBy: null, reviewedAt: null },
        { id: second, reviewClinicIds: [w.north.id] },
      ]);
      const events = await t.prisma.outboxEvent.findMany({ orderBy: { id: 'asc' } });
      expect(events).toMatchObject([
        { type: 'break-glass.opened', payload: { grantId: first, clinicIds: [w.south.id] } },
        { type: 'break-glass.opened', payload: { grantId: second, clinicIds: [w.north.id] } },
      ]);
    });

    it.each(rolesWith('clinic admin'))(
      'answers the %s as the matrix says',
      async (_, as, allowed) => {
        // Lovelace is at North, where everybody here works.
        const grantId = await openGrant(w.staff('nurse', w.south), w.lovelace);
        caller = as(w);
        const listed = await list();
        const reviewed = await review(grantId);

        expect([listed.status, reviewed.status]).toEqual(allowed ? [200, 200] : [403, 403]);
        const row = await t.prisma.breakGlassGrant.findUniqueOrThrow({ where: { id: grantId } });
        expect(row.reviewedBy).toBe(allowed ? accountOf(caller) : null);
        const entries = await audits('break-glass:review');
        expect(entries).toHaveLength(2);
        for (const each of entries) expect(each.outcome).toBe(allowed ? 'allowed' : 'denied');
      },
    );

    it('shows a grant to the admins of the patient’s clinics, with the reason', async () => {
      const nurse = w.staff('nurse');
      const grantId = await openGrant(nurse);

      caller = southAdmin();
      const { body } = await list().expect(200);
      expect(body).toEqual({
        nextCursor: null,
        items: [
          {
            id: grantId,
            patientId: w.byron.id,
            accountId: accountOf(nurse),
            reasonCode: 'emergency',
            reasonText: REASON,
            overdue: false,
            grantedAt: expect.any(String),
            expiresAt: expect.any(String),
            reviewedBy: null,
            reviewedAt: null,
            reviewOutcome: null,
            reviewNote: null,
          },
        ],
      });
      expect((await audits('break-glass:review')).at(-1)).toMatchObject({
        actorAccountId: accountOf(caller),
        resourceType: 'break-glass-grant',
        resourceIds: [grantId],
        outcome: 'allowed',
      });

      // Not to an admin of another clinic, or of another clinic group.
      caller = w.staff('clinic_admin');
      expect((await list({ status: 'all' }).expect(200)).body.items).toEqual([]);
      caller = { ...southAdmin(), clinicGroupId: w.otherGroup.id };
      expect((await list({ status: 'all' }).expect(200)).body.items).toEqual([]);
    });

    it('lets an admin of the patient’s clinic record what they found, once', async () => {
      const grantId = await openGrant();
      const admin = southAdmin();
      caller = admin;
      const note = 'Confirmed with the emergency department.';
      const { body } = await review(grantId, { outcome: 'justified', note: ` ${note} ` }).expect(
        200,
      );
      expect(body).toMatchObject({
        id: grantId,
        reviewedBy: accountOf(admin),
        reviewedAt: expect.any(String),
        reviewOutcome: 'justified',
        reviewNote: note,
      });
      expect((await audits('break-glass:review')).at(-1)).toMatchObject({
        actorAccountId: accountOf(admin),
        resourceType: 'break-glass-grant',
        resourceId: grantId,
        patientId: w.byron.id,
        breakGlassGrantId: grantId,
        outcome: 'allowed',
      });

      caller = southAdmin();
      const again = await review(grantId, { outcome: 'unjustified', note: 'I disagree.' });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('break-glass-already-reviewed');
      expect(await t.prisma.breakGlassGrant.findUnique({ where: { id: grantId } })).toMatchObject({
        reviewedBy: accountOf(admin),
        reviewOutcome: 'justified',
        reviewNote: note,
      });
    });

    it('takes one of two reviews that arrive together', async () => {
      const grantId = await openGrant();
      caller = southAdmin();
      const answers = await Promise.all([
        review(grantId),
        review(grantId, { outcome: 'unjustified', note: 'Nobody was on call.' }),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      const allowed = await t.prisma.auditEvent.count({
        where: { action: 'break-glass:review', resourceId: grantId, outcome: 'allowed' },
      });
      expect(allowed).toBe(1);
    });

    it('refuses an admin of another clinic or group, and a grant that does not exist', async () => {
      const grantId = await openGrant();
      caller = w.staff('clinic_admin');
      await review(grantId).expect(403);
      await review(randomUUID()).expect(404);
      caller = { ...southAdmin(), clinicGroupId: w.otherGroup.id };
      const foreign = await review(grantId).expect(404);
      expect(foreign.body.code).toBe('break-glass-grant-not-found');

      expect(await t.prisma.breakGlassGrant.count({ where: { reviewedBy: null } })).toBe(1);
      expect(await audits('break-glass:review')).toMatchObject([
        {
          outcome: 'denied',
          resourceId: grantId,
          patientId: w.byron.id,
          breakGlassGrantId: grantId,
        },
        { outcome: 'denied', patientId: null, breakGlassGrantId: null },
        { outcome: 'denied', clinicGroupId: w.otherGroup.id, patientId: null },
      ]);
    });

    it('never lets anybody review their own grant, whatever roles they hold', async () => {
      // A nurse at North who is also the admin of South, where Byron is registered.
      const nurse = w.staff('nurse');
      const both: TenantContext =
        nurse.actor.kind === 'staff'
          ? {
              ...nurse,
              actor: {
                ...nurse.actor,
                clinicRoles: [
                  ...nurse.actor.clinicRoles,
                  { clinicId: w.south.id, role: 'clinic_admin' },
                ],
              },
            }
          : nurse;
      const grantId = await openGrant(both);

      // They see it in the list, and cannot be the one who reviews it.
      expect((await list().expect(200)).body.items).toMatchObject([{ id: grantId }]);
      const own = await review(grantId).expect(403);
      expect(own.body.detail).toMatch(/their own/);
      expect((await audits('break-glass:review')).at(-1)).toMatchObject({
        outcome: 'denied',
        breakGlassGrantId: grantId,
      });
      expect(await t.prisma.breakGlassGrant.count({ where: { reviewedBy: null } })).toBe(1);

      caller = southAdmin();
      await review(grantId).expect(200);
    });

    it('opens an overdue grant to every clinic admin of the group, and still not to its clinician', async () => {
      // A nurse at North who is the only admin of South, where Byron is registered.
      const nurse = w.staff('nurse');
      const lone: TenantContext =
        nurse.actor.kind === 'staff'
          ? {
              ...nurse,
              actor: {
                ...nurse.actor,
                clinicRoles: [
                  ...nurse.actor.clinicRoles,
                  { clinicId: w.south.id, role: 'clinic_admin' },
                ],
              },
            }
          : nurse;
      const grantId = await openGrant(lone);
      const fresh = await openGrant(w.staff('physician'));
      const northAdmin = w.staff('clinic_admin');
      const idsFor = async (as: TenantContext, status: string) => {
        caller = as;
        const { body } = await list({ status }).expect(200);
        return body.items.map((item: { id: string; overdue: boolean }) => [item.id, item.overdue]);
      };

      // For three days it belongs to the admins of South, and she is the only one.
      expect(await idsFor(northAdmin, 'all')).toEqual([]);
      await review(grantId).expect(403);
      expect(await idsFor(lone, 'overdue')).toEqual([]);

      const granted = new Date(Date.now() - 3 * DAY_MS - 60_000);
      await t.prisma.breakGlassGrant.update({
        where: { id: grantId },
        data: { grantedAt: granted, expiresAt: new Date(granted.getTime() + 3_600_000) },
      });
      expect(await idsFor(lone, 'overdue')).toEqual([[grantId, true]]);
      expect(await idsFor(lone, 'pending')).toEqual([
        [fresh, false],
        [grantId, true],
      ]);
      expect(await idsFor(northAdmin, 'pending')).toEqual([[grantId, true]]);
      expect(await idsFor(northAdmin, 'overdue')).toEqual([[grantId, true]]);
      // Never another clinic group, and never somebody without the role.
      expect(await idsFor({ ...northAdmin, clinicGroupId: w.otherGroup.id }, 'all')).toEqual([]);
      caller = w.staff('nurse');
      await list().expect(403);

      caller = lone;
      await review(grantId).expect(403);
      caller = northAdmin;
      await review(fresh).expect(403);
      const { body } = await review(grantId).expect(200);
      expect(body).toMatchObject({ reviewedBy: accountOf(northAdmin), overdue: false });
      // Whoever reviewed it keeps seeing it.
      expect(await idsFor(northAdmin, 'reviewed')).toEqual([[grantId, false]]);
      expect(await idsFor(northAdmin, 'pending')).toEqual([]);
    });

    it('asks for a note when the access was not justified', async () => {
      const grantId = await openGrant();
      caller = southAdmin();
      for (const body of [
        {},
        { outcome: 'fine' },
        { outcome: 'unjustified' },
        { outcome: 'unjustified', note: '   ' },
        { outcome: 'justified', note: 'x'.repeat(1001) },
      ]) {
        const answer = await review(grantId, body).expect(400);
        expect(answer.body.code).toBe('invalid-request');
      }
      await review('not-an-id').expect(404);
      expect(await t.prisma.breakGlassGrant.count({ where: { reviewedBy: null } })).toBe(1);

      const { body } = await review(grantId, {
        outcome: 'unjustified',
        note: 'No emergency.',
      }).expect(200);
      expect(body).toMatchObject({ reviewOutcome: 'unjustified', reviewNote: 'No emergency.' });
    });

    it('lists pending grants first, and the others on request, in pages', async () => {
      const ids = [
        await openGrant(w.staff('nurse')),
        await openGrant(w.staff('nurse')),
        await openGrant(w.staff('physician')),
      ];
      caller = southAdmin();
      await review(ids[1]!).expect(200);
      const idsOf = async (query: Record<string, string | number>) => {
        const { body } = await list(query).expect(200);
        return { ids: body.items.map((item: { id: string }) => item.id), next: body.nextCursor };
      };

      expect((await idsOf({})).ids).toEqual([ids[2], ids[0]]);
      expect((await idsOf({ status: 'reviewed' })).ids).toEqual([ids[1]]);
      expect((await idsOf({ status: 'all' })).ids).toEqual([ids[2], ids[1], ids[0]]);

      const first = await idsOf({ status: 'all', limit: 2 });
      expect(first.ids).toEqual([ids[2], ids[1]]);
      const second = await idsOf({ status: 'all', limit: 2, cursor: first.next });
      expect(second).toEqual({ ids: [ids[0]], next: null });
      await list({ status: 'sometimes' }).expect(400);
      await list({ cursor: 'nonsense' }).expect(400);
    });

    it('writes a review once, whoever writes it', async () => {
      const grantId = await openGrant();
      const admin = southAdmin();
      const app = t.app.get(Database).for(admin);
      const write = (reviewOutcome: string) =>
        app.breakGlassGrant.updateMany({
          where: { id: grantId },
          data: { reviewedBy: accountOf(admin), reviewedAt: new Date(), reviewOutcome },
        });
      // Not by the account that opened it, whichever code asks.
      const opener = (await t.prisma.breakGlassGrant.findUniqueOrThrow({ where: { id: grantId } }))
        .accountId;
      await expect(
        app.breakGlassGrant.updateMany({ where: { id: grantId }, data: { reviewedBy: opener } }),
      ).rejects.toThrow();
      await write('justified');
      await expect(write('unjustified')).rejects.toThrow();
      // The clinics that review a grant are set when it is opened, and stay.
      await expect(
        app.breakGlassGrant.updateMany({ data: { reviewClinicIds: [w.north.id] } }),
      ).rejects.toThrow();
      expect(await t.prisma.breakGlassGrant.findUnique({ where: { id: grantId } })).toMatchObject({
        reviewOutcome: 'justified',
        reviewClinicIds: [w.south.id],
      });
    });
  });

  describe('the partitions of the audit log', () => {
    let job: AuditPartitionsJob;
    let months: { name: string; start: Date }[];
    beforeAll(async () => {
      job = t.app.get(AuditPartitionsJob);
      // This month and the next three, as the database counts them in UTC.
      months = await t.prisma.$queryRaw<{ name: string; start: Date }[]>`
        SELECT 'audit_events_' || to_char(month, 'YYYY_MM') AS name,
               month AT TIME ZONE 'UTC' AS start
        FROM generate_series(
          date_trunc('month', now() AT TIME ZONE 'UTC'),
          date_trunc('month', now() AT TIME ZONE 'UTC') + INTERVAL '3 months',
          INTERVAL '1 month'
        ) AS month
        ORDER BY month`;
    });
    // Whatever a test left behind, the next one and the other files find every partition.
    afterEach(async () => {
      await t.prisma.$executeRawUnsafe('DELETE FROM audit.audit_events_default');
      await job.run();
    });

    const drop = (...names: string[]) =>
      t.prisma.$executeRawUnsafe(
        `DROP TABLE IF EXISTS ${names.map((name) => `audit."${name}"`).join(', ')}`,
      );
    const existing = async () => {
      const rows = await t.prisma.$queryRaw<{ relname: string }[]>`
        SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'audit' AND c.relkind = 'r'`;
      const found = new Set(rows.map((row) => row.relname));
      return months.map(({ name }) => found.has(name));
    };
    const entryAt = (occurredAt: Date) =>
      t.prisma.auditEvent.create({
        data: {
          clinicGroupId: w.group.id,
          actorKind: 'system',
          action: 'patient:read',
          resourceType: 'patient',
          occurredAt,
        },
      });
    const tableOf = async (id: string) => {
      const [row] = await t.prisma.$queryRaw<{ name: string }[]>`
        SELECT c.relname AS name FROM audit_events e JOIN pg_class c ON c.oid = e.tableoid
        WHERE e.id = ${id}::uuid`;
      return row?.name;
    };

    it('makes the missing partitions of this month and the next three, and can run again', async () => {
      expect(months).toHaveLength(4);
      await drop(months[1]!.name, months[2]!.name, months[3]!.name);
      expect(await existing()).toEqual([true, false, false, false]);

      await job.run();
      expect(await existing()).toEqual([true, true, true, true]);
      await job.run();
      expect(await existing()).toEqual([true, true, true, true]);

      // A month begins at midnight UTC, wherever the server is.
      const first = await entryAt(months[2]!.start);
      const last = await entryAt(new Date(months[3]!.start.getTime() - 1));
      expect(await tableOf(first.id)).toBe(months[2]!.name);
      expect(await tableOf(last.id)).toBe(months[2]!.name);
    });

    it('raises the alarm when the default partition holds a row, and makes the other months', async () => {
      await drop(months[2]!.name, months[3]!.name);
      const stray = await entryAt(new Date(months[3]!.start.getTime() + DAY_MS));
      expect(await tableOf(stray.id)).toBe('audit_events_default');

      await expect(job.run()).rejects.toThrow(
        'audit-default-partition: 1 rows in the default partition, 1 months without a partition',
      );
      // The month of the stray row is blocked. The one before it was made all the same.
      expect(await existing()).toEqual([true, true, true, false]);

      // A row of a month that is too far ahead blocks nothing yet, and is still an alarm.
      await t.prisma.$executeRawUnsafe('DELETE FROM audit.audit_events_default');
      await job.run();
      expect(await existing()).toEqual([true, true, true, true]);
      await entryAt(new Date(months[3]!.start.getTime() + 3000 * DAY_MS));
      await expect(job.run()).rejects.toThrow(
        'audit-default-partition: 1 rows in the default partition, 0 months without a partition',
      );
    });

    it('lets two sessions make the same partitions at once', async () => {
      await drop(months[1]!.name, months[2]!.name, months[3]!.name);
      const app = t.app.get(Database).unscoped;
      const call = () => app.$queryRaw`SELECT blocked_months FROM ensure_next_audit_partitions()`;
      const answers = await Promise.all([call(), call(), call(), job.run()]);
      expect(answers.slice(0, 3)).toEqual([
        [{ blocked_months: 0 }],
        [{ blocked_months: 0 }],
        [{ blocked_months: 0 }],
      ]);
      expect(await existing()).toEqual([true, true, true, true]);
    });

    it('gives the application the one function, and no other way to make a table', async () => {
      const app = t.app.get(Database).unscoped;
      await expect(
        app.$executeRaw`SELECT ensure_audit_partitions('2031-01-01'::date, 1)`,
      ).rejects.toThrow(/permission denied/);
      await expect(
        app.$executeRawUnsafe(
          `CREATE TABLE audit.audit_events_2031_01 PARTITION OF public.audit_events
           FOR VALUES FROM ('2031-01-01') TO ('2031-02-01')`,
        ),
      ).rejects.toThrow();
      await expect(
        app.$executeRawUnsafe('DROP TABLE audit.audit_events_default'),
      ).rejects.toThrow();
      await expect(app.$queryRaw`SELECT * FROM ensure_next_audit_partitions()`).resolves.toEqual([
        { stray_rows: 0n, blocked_months: 0 },
      ]);
      const [role] = await t.prisma.$queryRaw<{ old: boolean; next: boolean }[]>`
        SELECT has_function_privilege('wardline_app', 'ensure_audit_partitions(date, integer)', 'EXECUTE') AS old,
               has_function_privilege('wardline_app', 'ensure_next_audit_partitions()', 'EXECUTE') AS next`;
      expect(role).toEqual({ old: false, next: true });
    });
  });
});
