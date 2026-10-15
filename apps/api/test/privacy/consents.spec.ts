import { randomUUID } from 'node:crypto';
import type { ConsentRecord } from '@wardline/contracts';
import { ConsentService } from '../../src/modules/privacy';
import { Database } from '../../src/platform/database';
import { startApp, type TenantContext, type TestApp } from '../app';
import { makeWorld, type World } from '../patients/world';

const DAY_MS = 86_400_000;
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS);

const consentsOf = (patient: { id: string }) => `/api/v1/patients/${patient.id}/consents`;
const accountOf = (ctx: TenantContext | null) =>
  ctx && 'accountId' in ctx.actor ? ctx.actor.accountId : null;

describe('consent records over HTTP', () => {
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
  const list = (patient: { id: string }, query = '') => t.http().get(consentsOf(patient) + query);
  const record = (patient: { id: string }, body: object) =>
    t.http().post(consentsOf(patient)).send(body);
  /** A row written straight to the table, to place it at a chosen moment. */
  const seed = (patient: { id: string }, kind: ConsentRecord['kind'], data: object) =>
    t.prisma.consent.create({
      data: {
        clinicGroupId: w.group.id,
        patientId: patient.id,
        kind,
        status: 'given',
        effectiveAt: daysFromNow(-1),
        ...data,
      },
    });
  /** Somebody in the other clinic group, with the role that may do the most here. */
  const outsider = async (): Promise<TenantContext> => {
    const { clinicId } = await t.prisma.patientClinic.findFirstOrThrow({
      where: { patientId: w.foreign.id },
    });
    return {
      clinicGroupId: w.otherGroup.id,
      actor: {
        kind: 'staff',
        accountId: randomUUID(),
        staffMemberId: randomUUID(),
        displayName: 'Other Person',
        clinicRoles: [{ clinicId, role: 'nurse' }],
      },
    };
  };

  describe('who may use the routes', () => {
    // docs/permissions-matrix.md: consent:read and consent:record, for all seven roles.
    it.each<[string, (w: World) => TenantContext, number, number]>([
      ['physician', (w) => w.staff('physician'), 200, 403],
      ['nurse', (w) => w.staff('nurse'), 200, 201],
      ['front desk', (w) => w.staff('front_desk'), 200, 201],
      ['billing', (w) => w.staff('billing'), 403, 403],
      ['clinic admin', (w) => w.staff('clinic_admin'), 200, 403],
      ['system admin', (w) => w.operator(), 403, 403],
      ['patient', (w) => w.portal(w.lovelace), 200, 201],
    ])('answers the %s as the matrix says', async (_, as, reading, recording) => {
      await seed(w.lovelace, 'treatment', {});
      caller = as(w);
      const read = await list(w.lovelace).expect(reading);
      expect(read.body.items?.length).toBe(reading === 200 ? 1 : undefined);
      await record(w.lovelace, { kind: 'sms', status: 'given' }).expect(recording);

      expect(await t.prisma.consent.count()).toBe(recording === 201 ? 2 : 1);
      const outcome = (status: number) => (status === 403 ? 'denied' : 'allowed');
      expect(await audits('consent:read')).toMatchObject([{ outcome: outcome(reading) }]);
      expect(await audits('consent:record')).toMatchObject([{ outcome: outcome(recording) }]);
    });

    it('refuses staff of another clinic, and records it with the patient', async () => {
      await seed(w.lovelace, 'treatment', {});
      for (const role of ['physician', 'nurse', 'front_desk', 'clinic_admin'] as const) {
        caller = w.staff(role, w.south);
        const { body } = await list(w.lovelace, '?history=true').expect(403);
        expect(body.items).toBeUndefined();
      }
      caller = w.staff('nurse', w.south);
      await record(w.lovelace, { kind: 'sms', status: 'withdrawn' }).expect(403);

      expect(await t.prisma.consent.count()).toBe(1);
      expect(await audits('consent:read')).toHaveLength(4);
      expect(await audits('consent:record')).toMatchObject([
        {
          outcome: 'denied',
          resourceType: 'patient',
          patientId: w.lovelace.id,
          actorAccountId: accountOf(caller),
        },
      ]);
    });

    it('lets staff reach a patient through any clinic where they are registered', async () => {
      caller = w.staff('front_desk', w.south);
      await record(w.both, { kind: 'email', status: 'given' }).expect(201);
      await list(w.both).expect(200);
      expect(await audits('consent:read')).toMatchObject([{ clinicId: w.south.id }]);
    });

    it('lets patients read and record their own consents, and nobody else’s', async () => {
      await seed(w.byron, 'sms', {});
      caller = w.portal(w.lovelace);
      await record(w.lovelace, { kind: 'email', status: 'given' }).expect(201);
      const own = await list(w.lovelace).expect(200);
      expect(own.body.items).toMatchObject([{ kind: 'email', recordedBy: accountOf(caller) }]);

      await list(w.byron).expect(403);
      await record(w.byron, { kind: 'sms', status: 'withdrawn' }).expect(403);
      expect(await t.prisma.consent.count({ where: { patientId: w.byron.id } })).toBe(1);
    });

    it('says not found across clinic groups, in both directions, like for no patient', async () => {
      await seed(w.lovelace, 'treatment', {});
      caller = w.staff('nurse');
      for (const patient of [w.foreign, { id: randomUUID() }]) {
        const read = await list(patient).expect(404);
        expect(read.body.code).toBe('patient-not-found');
        await record(patient, { kind: 'sms', status: 'given' }).expect(404);
      }
      caller = await outsider();
      await list(w.lovelace, '?history=true').expect(404);
      await record(w.lovelace, { kind: 'treatment', status: 'withdrawn' }).expect(404);

      expect(await t.prisma.consent.count()).toBe(1);
      // Each attempt is on record in the caller's own group, as an ID and not as a patient.
      const refusals = await t.prisma.auditEvent.findMany();
      expect(refusals).toHaveLength(6);
      for (const refusal of refusals) {
        expect(refusal).toMatchObject({ outcome: 'denied', patientId: null });
      }
      expect(refusals.filter((row) => row.clinicGroupId === w.otherGroup.id)).toMatchObject([
        { resourceId: w.lovelace.id },
        { resourceId: w.lovelace.id },
      ]);
    });

    it('asks for a sign-in', async () => {
      await list(w.lovelace).expect(401);
      await record(w.lovelace, { kind: 'sms', status: 'given' }).expect(401);
    });
  });

  describe('recording', () => {
    it('adds a record that counts at once, with who recorded it and an audit entry', async () => {
      caller = w.staff('front_desk');
      const before = Date.now();
      const { body } = await record(w.lovelace, {
        kind: 'sms',
        status: 'given',
        note: '  Signed the paper form  ',
      }).expect(201);

      expect(body).toEqual({
        id: expect.any(String),
        kind: 'sms',
        status: 'given',
        effectiveAt: expect.any(String),
        note: 'Signed the paper form',
        recordedBy: accountOf(caller),
        recordedAt: expect.any(String),
        current: true,
      });
      // Within a minute, so that the test does not depend on the two clocks agreeing exactly.
      expect(Math.abs(Date.parse(body.effectiveAt) - before)).toBeLessThan(60_000);
      expect(await t.prisma.consent.findMany()).toMatchObject([
        { id: body.id, clinicGroupId: w.group.id, patientId: w.lovelace.id },
      ]);
      expect(await t.prisma.auditEvent.findMany()).toMatchObject([
        {
          action: 'consent:record',
          resourceType: 'consent',
          resourceId: body.id,
          patientId: w.lovelace.id,
          clinicId: w.north.id,
          actorRoles: ['front_desk'],
          outcome: 'allowed',
          requestId: 'request-by-front_desk',
        },
      ]);
    });

    it('withdraws by adding a second record, and keeps the first', async () => {
      caller = w.staff('nurse');
      const given = await record(w.lovelace, { kind: 'group_sharing', status: 'given' });
      const withdrawn = await record(w.lovelace, { kind: 'group_sharing', status: 'withdrawn' });

      const { body } = await list(w.lovelace, '?history=true').expect(200);
      expect(body.items).toMatchObject([
        { id: withdrawn.body.id, status: 'withdrawn', current: true },
        { id: given.body.id, status: 'given', current: false },
      ]);
    });

    it('takes a moment in the past or the future, and says whether the record counts yet', async () => {
      caller = w.staff('nurse');
      const lastWeek = daysFromNow(-7).toISOString();
      const past = await record(w.lovelace, {
        kind: 'email',
        status: 'given',
        effectiveAt: lastWeek,
      });
      expect(past.body).toMatchObject({ effectiveAt: lastWeek, current: true });

      const nextWeek = daysFromNow(7).toISOString();
      const future = await record(w.lovelace, {
        kind: 'email',
        status: 'withdrawn',
        effectiveAt: nextWeek,
      }).expect(201);
      expect(future.body).toMatchObject({ effectiveAt: nextWeek, current: false });
    });

    it('names the wrong fields without repeating them', async () => {
      caller = w.staff('nurse');
      const wrong = {
        kind: 'fax',
        status: 'maybe',
        effectiveAt: 'yesterday',
        note: 'x'.repeat(501),
      };
      const response = await record(w.lovelace, wrong).expect(400);
      expect(response.body.code).toBe('invalid-request');
      expect(response.body.fields.map((field: { path: string }) => field.path).sort()).toEqual([
        'effectiveAt',
        'kind',
        'note',
        'status',
      ]);
      expect(response.text).not.toContain('yesterday');
      await record(w.lovelace, { kind: 'sms' }).expect(400);
      // PostgreSQL has no year 0, so this has to stop here and not at the insert.
      const ancient = { kind: 'sms', status: 'given', effectiveAt: '0000-01-01T00:00:00Z' };
      await record(w.lovelace, ancient).expect(400);
      await list(w.lovelace, '?history=yes').expect(400);
      expect(await t.prisma.consent.count()).toBe(0);
    });

    it('writes nothing when the audit entry cannot be written', async () => {
      caller = { ...w.staff('nurse'), sessionId: 'not-a-uuid' };
      await record(w.lovelace, { kind: 'sms', status: 'given' }).expect(500);
      await list(w.lovelace).expect(500);
      expect(await t.prisma.consent.count()).toBe(0);
    });

    it('keeps records in rows that the application cannot rewrite', async () => {
      await seed(w.lovelace, 'sms', {});
      const db = t.app.get(Database).for({ clinicGroupId: w.group.id });
      await expect(db.consent.updateMany({ data: { status: 'withdrawn' } })).rejects.toThrow(
        /permission denied/,
      );
      await expect(db.consent.deleteMany()).rejects.toThrow(/permission denied/);
    });
  });

  describe('reading', () => {
    it('shows the current record of each kind, and all of them with history', async () => {
      const old = await seed(w.lovelace, 'sms', { effectiveAt: daysFromNow(-30) });
      const sms = await seed(w.lovelace, 'sms', { status: 'withdrawn', note: 'By phone' });
      const treatment = await seed(w.lovelace, 'treatment', {});
      await seed(w.byron, 'email', {});

      caller = w.staff('clinic_admin');
      const current = await list(w.lovelace).expect(200);
      expect(current.body).toEqual({
        items: [
          {
            id: treatment.id,
            kind: 'treatment',
            status: 'given',
            effectiveAt: treatment.effectiveAt.toISOString(),
            note: null,
            recordedBy: null,
            recordedAt: treatment.createdAt.toISOString(),
            current: true,
          },
          expect.objectContaining({ id: sms.id, status: 'withdrawn', note: 'By phone' }),
        ],
      });

      const history = await list(w.lovelace, '?history=true').expect(200);
      expect(history.body.items).toMatchObject([
        { id: treatment.id, current: true },
        { id: sms.id, current: true },
        { id: old.id, current: false },
      ]);
      expect(await audits('consent:read')).toMatchObject([
        {
          resourceType: 'consent',
          resourceId: null,
          resourceIds: [treatment.id, sms.id],
          patientId: w.lovelace.id,
          clinicId: w.north.id,
          actorRoles: ['clinic_admin'],
          outcome: 'allowed',
        },
        { resourceIds: [treatment.id, sms.id, old.id] },
      ]);
    });

    it('answers with an empty list, and still records the read, when nothing was recorded', async () => {
      caller = w.staff('physician');
      const { body } = await list(w.lovelace).expect(200);
      expect(body).toEqual({ items: [] });
      expect(await audits('consent:read')).toMatchObject([
        { patientId: w.lovelace.id, resourceIds: [] },
      ]);
    });

    it('counts the newest moment that has passed, whenever the row was added', async () => {
      const recent = await seed(w.lovelace, 'email', { effectiveAt: daysFromNow(-2) });
      // Added later, about an earlier time: a form that turned up late does not win.
      await seed(w.lovelace, 'email', { status: 'withdrawn', effectiveAt: daysFromNow(-9) });
      // Not yet in force.
      const planned = await seed(w.lovelace, 'email', {
        status: 'withdrawn',
        effectiveAt: daysFromNow(3),
      });

      caller = w.staff('nurse');
      const current = await list(w.lovelace).expect(200);
      expect(current.body.items).toMatchObject([{ id: recent.id, status: 'given' }]);
      const history = await list(w.lovelace, '?history=true').expect(200);
      expect(
        history.body.items
          .filter((item: ConsentRecord) => item.current)
          .map(({ id }: ConsentRecord) => id),
      ).toEqual([recent.id]);
      expect(history.body.items[0]).toMatchObject({ id: planned.id, current: false });
    });

    it('shows nothing for a kind whose only record is not in force yet', async () => {
      await seed(w.lovelace, 'sms', { effectiveAt: daysFromNow(1) });
      caller = w.staff('nurse');
      const { body } = await list(w.lovelace).expect(200);
      expect(body.items).toEqual([]);
    });

    it('gives a tie to the row that was added last', async () => {
      caller = w.staff('front_desk');
      const effectiveAt = daysFromNow(-1).toISOString();
      for (const status of ['given', 'withdrawn', 'given', 'withdrawn'] as const) {
        await record(w.lovelace, { kind: 'treatment', status, effectiveAt }).expect(201);
        const { body } = await list(w.lovelace).expect(200);
        expect(body.items).toMatchObject([{ kind: 'treatment', status }]);
      }
    });
  });
});

describe('the current consent, as other domains ask for it', () => {
  let t: TestApp;
  let w: World;
  let db: Database;
  let consents: ConsentService;
  beforeAll(async () => {
    t = await startApp();
    db = t.app.get(Database);
    consents = t.app.get(ConsentService);
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await makeWorld(t);
  });

  const seed = (kind: ConsentRecord['kind'], status: ConsentRecord['status'], days: number) =>
    t.prisma.consent.create({
      data: {
        clinicGroupId: w.group.id,
        patientId: w.lovelace.id,
        kind,
        status,
        effectiveAt: daysFromNow(days),
      },
    });

  it('means not given when nothing was recorded', async () => {
    const nurse = w.staff('nurse');
    expect(await consents.current(nurse, db.for(nurse), w.lovelace.id, 'group_sharing')).toEqual({
      given: false,
      consentId: null,
    });
  });

  it('follows the newest record of that kind that is in force, and names it', async () => {
    const given = await seed('group_sharing', 'given', -5);
    await seed('sms', 'withdrawn', -1);
    await seed('group_sharing', 'withdrawn', 2);
    const nurse = w.staff('nurse');
    const ask = (kind: ConsentRecord['kind']) =>
      consents.current(nurse, db.for(nurse), w.lovelace.id, kind);

    expect(await ask('group_sharing')).toEqual({ given: true, consentId: given.id });
    expect(await ask('sms')).toMatchObject({ given: false, consentId: expect.any(String) });
    expect(await ask('email')).toEqual({ given: false, consentId: null });

    const withdrawn = await seed('group_sharing', 'withdrawn', -3);
    expect(await ask('group_sharing')).toEqual({ given: false, consentId: withdrawn.id });
  });

  it('sees a record added in the same transaction', async () => {
    const nurse = w.staff('nurse');
    const patient = { patientId: w.lovelace.id, audit: { patientId: w.lovelace.id } };
    await db.transaction(nurse, async (tx) => {
      const added = await consents.record(nurse, tx, patient, { kind: 'sms', status: 'given' });
      expect(await consents.current(nurse, tx, w.lovelace.id, 'sms')).toEqual({
        given: true,
        consentId: added.id,
      });
    });
  });

  it('counts a withdrawal made on another connection since the transaction began', async () => {
    const given = await seed('sms', 'given', -1);
    const nurse = w.staff('nurse');
    const patient = { patientId: w.lovelace.id, audit: { patientId: w.lovelace.id } };
    await db.transaction(nurse, async (tx) => {
      // The first statement fixes the moment the transaction began.
      expect(await consents.current(nurse, tx, w.lovelace.id, 'sms')).toEqual({
        given: true,
        consentId: given.id,
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const withdrawn = await db.transaction(nurse, (other) =>
        consents.record(nurse, other, patient, { kind: 'sms', status: 'withdrawn' }),
      );
      expect(withdrawn.current).toBe(true);

      expect(await consents.current(nurse, tx, w.lovelace.id, 'sms')).toEqual({
        given: false,
        consentId: withdrawn.id,
      });
      const { items } = await consents.list(nurse, tx, patient, { history: false });
      expect(items).toMatchObject([{ id: withdrawn.id, status: 'withdrawn' }]);
    });
  });

  it('keeps the read on record when the caller’s transaction rolls back', async () => {
    await seed('sms', 'given', -1);
    const nurse = w.staff('nurse');
    const patient = { patientId: w.lovelace.id, audit: { patientId: w.lovelace.id } };
    const work = db.transaction(nurse, async (tx) => {
      await consents.list(nurse, tx, patient, { history: true });
      throw new Error('the caller failed afterwards');
    });
    await expect(work).rejects.toThrow('the caller failed afterwards');
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([
      { action: 'consent:read', patientId: w.lovelace.id, outcome: 'allowed' },
    ]);
  });

  it('refuses to record outside a transaction', async () => {
    const nurse = w.staff('nurse');
    const patient = { patientId: w.lovelace.id, audit: { patientId: w.lovelace.id } };
    await expect(
      consents.record(nurse, db.for(nurse), patient, { kind: 'sms', status: 'given' }),
    ).rejects.toThrow(/needs a transaction/);
    expect(await t.prisma.consent.count()).toBe(0);
  });

  it('answers for its own clinic group only, and records nothing', async () => {
    await seed('group_sharing', 'given', -1);
    const elsewhere = { clinicGroupId: w.otherGroup.id, actor: w.staff('nurse').actor };
    expect(
      await consents.current(elsewhere, db.for(elsewhere), w.lovelace.id, 'group_sharing'),
    ).toEqual({ given: false, consentId: null });
    expect(await t.prisma.auditEvent.count()).toBe(0);
  });

  it('keeps every one of several records made at once, and agrees with the list on the winner', async () => {
    const nurse = w.staff('nurse');
    const patient = { patientId: w.lovelace.id, audit: { patientId: w.lovelace.id } };
    const effectiveAt = daysFromNow(-1).toISOString();
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        db.transaction(nurse, (tx) =>
          consents.record(nurse, tx, patient, {
            kind: 'email',
            status: index % 2 ? 'given' : 'withdrawn',
            effectiveAt,
          }),
        ),
      ),
    );

    expect(await t.prisma.consent.count()).toBe(8);
    expect(await t.prisma.auditEvent.count({ where: { action: 'consent:record' } })).toBe(8);
    const { items } = await consents.list(nurse, db.for(nurse), patient, { history: true });
    const winners = items.filter((item) => item.current);
    expect(winners).toHaveLength(1);
    expect(await consents.current(nurse, db.for(nurse), w.lovelace.id, 'email')).toEqual({
      given: winners[0]!.status === 'given',
      consentId: winners[0]!.id,
    });
  });
});
