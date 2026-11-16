import { randomUUID } from 'node:crypto';
import type { StaffRole } from '@wardline/db';
import { PatientAccess } from '../../src/modules/patients';
import { Database } from '../../src/platform/database';
import { startApp, type TenantContext, type TestApp } from '../app';
import { makeWorld, type World } from '../patients/world';

const BREAK_GLASS = '/api/v1/break-glass';
const PATIENTS = '/api/v1/patients';
const HOUR_MS = 3_600_000;
const REASON = 'Brought in unconscious, no relative present';

const accountOf = (ctx: TenantContext | null) =>
  ctx && 'accountId' in ctx.actor ? ctx.actor.accountId : '';
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('break-glass, sharing consent and restricted records', () => {
  let t: TestApp;
  let w: World;
  let db: Database;
  let access: PatientAccess;
  let caller: TenantContext | null = null;
  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
    db = t.app.get(Database);
    access = t.app.get(PatientAccess);
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await makeWorld(t);
    caller = null;
  });

  const audits = (action: string) =>
    t.prisma.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } });
  const open = (patient: { id: string }, body: object = {}) =>
    t
      .http()
      .post(BREAK_GLASS)
      .send({ patientId: patient.id, reasonCode: 'emergency', reasonText: REASON, ...body });
  const read = (patient: { id: string }) => t.http().get(`${PATIENTS}/${patient.id}`);
  /** A grant written straight to the table, to end at a chosen moment. */
  const seedGrant = (ctx: TenantContext, patient: { id: string }, endsInMs: number) =>
    t.prisma.breakGlassGrant.create({
      data: {
        clinicGroupId: ctx.clinicGroupId,
        accountId: accountOf(ctx),
        patientId: patient.id,
        reasonCode: 'emergency',
        reasonText: REASON,
        grantedAt: new Date(Date.now() + endsInMs - HOUR_MS),
        expiresAt: new Date(Date.now() + endsInMs),
      },
    });
  const share = (patient: { id: string }, status: 'given' | 'withdrawn' = 'given') =>
    t.prisma.consent.create({
      data: {
        clinicGroupId: w.group.id,
        patientId: patient.id,
        kind: 'group_sharing',
        status,
        effectiveAt: new Date(Date.now() - 1000),
      },
    });
  /** A real staff member, because a care team points at one. */
  const hire = async (role: StaffRole, clinic = w.north) => {
    const { account, staffMember } = await t.make.staff(w.group, [{ clinic, role }]);
    const ctx: TenantContext = {
      clinicGroupId: w.group.id,
      actor: {
        kind: 'staff',
        accountId: account.id,
        staffMemberId: staffMember.id,
        displayName: staffMember.displayName,
        clinicRoles: [{ clinicId: clinic.id, role }],
      },
    };
    return { ctx, staffMemberId: staffMember.id };
  };
  const restrict = (patient: { id: string }, body: object) =>
    t.http().put(`${PATIENTS}/${patient.id}/restriction`).send(body);

  describe('opening a grant', () => {
    // docs/permissions-matrix.md: break-glass:open, for all seven roles. Byron is registered
    // at South only, and everybody here works at North.
    it.each<[string, (w: World) => TenantContext, number]>([
      ['physician', (w) => w.staff('physician'), 201],
      ['nurse', (w) => w.staff('nurse'), 201],
      ['front desk', (w) => w.staff('front_desk'), 403],
      ['billing', (w) => w.staff('billing'), 403],
      ['clinic admin', (w) => w.staff('clinic_admin'), 403],
      ['system admin', (w) => w.operator(), 403],
      ['patient', (w) => w.portal(w.byron), 403],
    ])('answers the %s as the matrix says', async (_, as, status) => {
      caller = as(w);
      await open(w.byron).expect(status);
      expect(await t.prisma.breakGlassGrant.count()).toBe(status === 201 ? 1 : 0);
      expect(await audits('break-glass:open')).toMatchObject([
        { outcome: status === 201 ? 'allowed' : 'denied' },
      ]);
    });

    it('lasts an hour, for one clinician and one patient, and is on record with its reason', async () => {
      caller = w.staff('nurse');
      const { body } = await open(w.byron, { reasonText: `  ${REASON}  ` }).expect(201);

      expect(body).toEqual({
        id: expect.any(String),
        patientId: w.byron.id,
        reasonCode: 'emergency',
        grantedAt: expect.any(String),
        expiresAt: expect.any(String),
      });
      expect(Date.parse(body.expiresAt) - Date.parse(body.grantedAt)).toBe(HOUR_MS);
      expect(await t.prisma.breakGlassGrant.findMany()).toMatchObject([
        {
          id: body.id,
          clinicGroupId: w.group.id,
          accountId: accountOf(caller),
          patientId: w.byron.id,
          reasonText: REASON,
          reviewedBy: null,
          reviewOutcome: null,
        },
      ]);
      expect(await t.prisma.auditEvent.findMany()).toMatchObject([
        {
          action: 'break-glass:open',
          resourceType: 'break-glass-grant',
          resourceId: body.id,
          patientId: w.byron.id,
          breakGlassGrantId: body.id,
          actorAccountId: accountOf(caller),
          outcome: 'allowed',
        },
      ]);
    });

    it('tells whoever listens, with IDs only', async () => {
      caller = w.staff('physician');
      const { body } = await open(w.byron).expect(201);
      expect(await t.prisma.outboxEvent.findMany()).toMatchObject([
        {
          type: 'break-glass.opened',
          clinicGroupId: w.group.id,
          payload: { grantId: body.id, patientId: w.byron.id, accountId: accountOf(caller) },
        },
      ]);
    });

    it('refuses a second grant while one is open, and names the open one', async () => {
      caller = w.staff('nurse');
      const first = await open(w.byron).expect(201);
      const second = await open(w.byron, { reasonCode: 'other' }).expect(409);
      expect(second.body).toMatchObject({
        code: 'break-glass-already-open',
        grantId: first.body.id,
        expiresAt: first.body.expiresAt,
      });
      expect(await t.prisma.breakGlassGrant.count()).toBe(1);
      expect(await t.prisma.outboxEvent.count()).toBe(1);

      // Somebody else, and another patient, each need their own.
      const other = await t.make.patient(w.group, [w.south]);
      await open(other).expect(201);
      caller = w.staff('nurse');
      await open(w.byron).expect(201);
    });

    it('opens one grant when the same clinician asks several times at once', async () => {
      caller = w.staff('physician');
      const answers = await Promise.all(Array.from({ length: 6 }, () => open(w.byron)));
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
      expect(await t.prisma.breakGlassGrant.count()).toBe(1);
      expect(await t.prisma.outboxEvent.count()).toBe(1);
    });

    it('opens a new grant once the old one has ended', async () => {
      caller = w.staff('nurse');
      await seedGrant(caller, w.byron, -1000);
      await open(w.byron).expect(201);
      expect(await t.prisma.breakGlassGrant.count()).toBe(2);
    });

    it('refuses when the clinician can read the notes without one', async () => {
      caller = w.staff('nurse');
      const own = await open(w.lovelace).expect(409);
      expect(own.body.code).toBe('break-glass-not-needed');

      await share(w.byron);
      const shared = await open(w.byron).expect(409);
      expect(shared.body.code).toBe('break-glass-not-needed');
      expect(await t.prisma.breakGlassGrant.count()).toBe(0);
      expect(await t.prisma.outboxEvent.count()).toBe(0);
    });

    it('needs a reason from the list and an explanation of twenty characters', async () => {
      caller = w.staff('nurse');
      // Exactly twenty.
      await open(w.byron, { reasonText: 'Too short to explain' }).expect(201);
      caller = w.staff('nurse');
      const wrong = await open(w.byron, {
        reasonCode: 'curious',
        reasonText: 'Nineteen characters',
      });
      expect(wrong.status).toBe(400);
      expect(wrong.body.fields.map((field: { path: string }) => field.path).sort()).toEqual([
        'reasonCode',
        'reasonText',
      ]);
      expect(wrong.text).not.toContain('Nineteen');
      await t
        .http()
        .post(BREAK_GLASS)
        .send({ reasonCode: 'emergency', reasonText: REASON })
        .expect(400);
    });

    it('says not found for a patient of another clinic group, and for nobody', async () => {
      caller = w.staff('physician');
      for (const patient of [w.foreign, { id: randomUUID() }]) {
        const { body } = await open(patient).expect(404);
        expect(body.code).toBe('patient-not-found');
      }
      caller = { ...w.staff('physician'), clinicGroupId: w.otherGroup.id };
      await open(w.byron).expect(404);
      expect(await t.prisma.breakGlassGrant.count()).toBe(0);
      expect(await t.prisma.outboxEvent.count()).toBe(0);
    });

    it('keeps who, whom, why and until when out of reach of the application', async () => {
      const nurse = w.staff('nurse');
      const grant = await seedGrant(nurse, w.byron, 1000);
      const app = db.for({ clinicGroupId: w.group.id });
      const later = new Date(Date.now() + 24 * HOUR_MS);
      await expect(app.breakGlassGrant.updateMany({ data: { expiresAt: later } })).rejects.toThrow(
        /permission denied/,
      );
      await expect(
        app.breakGlassGrant.updateMany({ data: { reasonText: 'Rewritten afterwards' } }),
      ).rejects.toThrow(/permission denied/);
      await expect(app.breakGlassGrant.deleteMany()).rejects.toThrow(/permission denied/);
      // The review, which arrives with its own route, is the one thing that may be filled in.
      await app.breakGlassGrant.updateMany({ data: { reviewedBy: randomUUID() } });
      expect(await t.prisma.breakGlassGrant.findMany()).toMatchObject([
        { id: grant.id, expiresAt: grant.expiresAt, reasonText: REASON },
      ]);
    });
  });

  describe('reading under a grant', () => {
    it('opens the record of that patient, and every read carries the grant', async () => {
      caller = w.staff('nurse');
      await read(w.byron).expect(403);
      const grant = await open(w.byron).expect(201);

      const { body } = await read(w.byron).expect(200);
      expect(body).toMatchObject({
        id: w.byron.id,
        identity: { familyName: 'Byron' },
        demographics: expect.any(Object),
        // Insurance is not something a nurse reads, with or without a grant.
        withheld: ['insurance'],
      });
      await t.http().get(`${PATIENTS}/${w.byron.id}/consents`).expect(200);

      const underGrant = {
        breakGlassGrantId: grant.body.id,
        patientId: w.byron.id,
        clinicId: null,
      };
      expect(await audits('patient:read')).toMatchObject([
        { outcome: 'denied', breakGlassGrantId: null },
        { outcome: 'allowed', ...underGrant, actorRoles: ['nurse'] },
      ]);
      expect(await audits('consent:read')).toMatchObject([{ outcome: 'allowed', ...underGrant }]);
    });

    it('opens notes, orders and results to other domains without code of their own', async () => {
      const physician = w.staff('physician');
      const grant = await seedGrant(physician, w.byron, 60_000);
      for (const permission of [
        'visit:read',
        'visit-note:read',
        'attachment:read',
        'order:read',
        'lab-result:read',
        'patient.allergies:read',
        'patient.history:read',
      ] as const) {
        const answer = await access.require(physician, db.for(physician), w.byron.id, permission);
        expect(answer).toMatchObject({
          permission,
          basis: 'break-glass',
          audit: { patientId: w.byron.id, breakGlassGrantId: grant.id },
        });
        expect(answer.clinicId).toBeUndefined();
      }
    });

    it('refuses every write', async () => {
      const nurse = w.staff('nurse');
      await seedGrant(nurse, w.byron, 60_000);
      caller = nurse;
      await t
        .http()
        .patch(`${PATIENTS}/${w.byron.id}/demographics`)
        .send({ version: 1, language: 'es' })
        .expect(403);
      await t
        .http()
        .post(`${PATIENTS}/${w.byron.id}/consents`)
        .send({ kind: 'sms', status: 'withdrawn' })
        .expect(403);
      for (const permission of [
        'visit:open',
        'visit-note:create',
        'attachment:create',
        'order:draft',
        'patient.allergies:update',
        'appointment:book',
      ] as const) {
        await expect(
          access.require(nurse, db.for(nurse), w.byron.id, permission),
        ).rejects.toMatchObject({ status: 403 });
      }
      expect(await t.prisma.patient.findUnique({ where: { id: w.byron.id } })).toMatchObject({
        language: 'en',
        version: 1,
      });
      expect(await t.prisma.consent.count()).toBe(0);
    });

    it('opens nothing for another patient, or for another clinician', async () => {
      const other = await t.make.patient(w.group, [w.south]);
      caller = w.staff('nurse');
      await seedGrant(caller, w.byron, 60_000);
      await read(w.byron).expect(200);
      await read(other).expect(403);

      caller = w.staff('nurse');
      await read(w.byron).expect(403);
    });

    it('never reaches another clinic group', async () => {
      const nurse = w.staff('nurse');
      // A grant in the other group, held by the same account ID.
      await seedGrant({ ...nurse, clinicGroupId: w.otherGroup.id }, w.foreign, 60_000);
      caller = nurse;
      await read(w.foreign).expect(404);
      await expect(
        access.require(nurse, db.for(nurse), w.foreign.id, 'visit-note:read'),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('ends to the second', async () => {
      const nurse = w.staff('nurse');
      caller = nurse;
      await seedGrant(nurse, w.byron, -1000);
      await read(w.byron).expect(403);

      await seedGrant(nurse, w.byron, 2500);
      await read(w.byron).expect(200);
      await wait(2600);
      await read(w.byron).expect(403);
    });

    it('ends inside a transaction that began while it was open', async () => {
      const physician = w.staff('physician');
      await seedGrant(physician, w.byron, 2000);
      const work = db.transaction(physician, async (tx) => {
        const before = await access.require(physician, tx, w.byron.id, 'order:read');
        expect(before.basis).toBe('break-glass');
        await wait(2200);
        await access.require(physician, tx, w.byron.id, 'order:read');
      });
      await expect(work).rejects.toMatchObject({ status: 403 });
      expect(await audits('order:read')).toMatchObject([
        { outcome: 'denied', patientId: w.byron.id },
      ]);
    });

    it('is not for roles other than physician and nurse, even with a grant on file', async () => {
      const frontDesk = w.staff('front_desk');
      await seedGrant(frontDesk, w.byron, 60_000);
      caller = frontDesk;
      await read(w.byron).expect(403);
    });
  });

  describe('consent to share across the group', () => {
    it('lets physicians and nurses of other clinics read, and nobody else', async () => {
      await share(w.byron);
      for (const role of ['physician', 'nurse'] as const) {
        caller = w.staff(role);
        const { body } = await read(w.byron).expect(200);
        expect(body.identity).toMatchObject({ familyName: 'Byron' });
        const notes = await access.require(caller, db.for(caller), w.byron.id, 'visit-note:read');
        expect(notes).toMatchObject({ basis: 'sharing', audit: { patientId: w.byron.id } });
        expect(notes.audit.breakGlassGrantId).toBeUndefined();
      }
      for (const role of ['front_desk', 'billing', 'clinic_admin'] as const) {
        caller = w.staff(role);
        await read(w.byron).expect(403);
      }
      // Consent given by one patient opens nobody else's record.
      const other = await t.make.patient(w.group, [w.south]);
      caller = w.staff('physician');
      await read(other).expect(403);
    });

    it('allows reading only', async () => {
      await share(w.byron);
      const nurse = w.staff('nurse');
      for (const permission of ['visit-note:create', 'order:draft', 'consent:record'] as const) {
        await expect(
          access.require(nurse, db.for(nurse), w.byron.id, permission),
        ).rejects.toMatchObject({ status: 403 });
      }
    });

    it('stops when the consent is withdrawn, and never crosses the clinic group', async () => {
      await share(w.byron);
      caller = w.staff('nurse');
      await read(w.byron).expect(200);
      await share(w.byron, 'withdrawn');
      await read(w.byron).expect(403);

      await t.prisma.consent.create({
        data: {
          clinicGroupId: w.otherGroup.id,
          patientId: w.foreign.id,
          kind: 'group_sharing',
          status: 'given',
          effectiveAt: new Date(Date.now() - 1000),
        },
      });
      await read(w.foreign).expect(404);
    });
  });

  describe('restricting a record', () => {
    // docs/permissions-matrix.md: patient:restrict, for all seven roles.
    it.each<[string, (w: World) => TenantContext, number]>([
      ['physician', (w) => w.staff('physician'), 403],
      ['nurse', (w) => w.staff('nurse'), 403],
      ['front desk', (w) => w.staff('front_desk'), 403],
      ['billing', (w) => w.staff('billing'), 403],
      ['clinic admin', (w) => w.staff('clinic_admin'), 200],
      ['system admin', (w) => w.operator(), 403],
      ['patient', (w) => w.portal(w.lovelace), 403],
    ])('answers the %s as the matrix says', async (_, as, status) => {
      caller = as(w);
      await restrict(w.lovelace, { version: 1, restricted: true, careTeam: [] }).expect(status);
      expect(await t.prisma.patient.findUnique({ where: { id: w.lovelace.id } })).toMatchObject({
        restricted: status === 200,
      });
      expect(await audits('patient:restrict')).toMatchObject([
        { outcome: status === 200 ? 'allowed' : 'denied' },
      ]);
    });

    it('is for the admin of a clinic where the patient is registered, in the same group', async () => {
      const body = { version: 1, restricted: true, careTeam: [] };
      caller = w.staff('clinic_admin', w.south);
      await restrict(w.lovelace, body).expect(403);
      await restrict(w.foreign, body).expect(404);
      caller = { ...w.staff('clinic_admin'), clinicGroupId: w.otherGroup.id };
      await restrict(w.lovelace, body).expect(404);
      expect(await t.prisma.patient.count({ where: { restricted: true } })).toBe(0);
    });

    it('names the care team, keeps what changed, and ends the rows of people who leave', async () => {
      const [doctor, nurse] = [await hire('physician'), await hire('nurse')];
      caller = w.staff('clinic_admin');
      const first = await restrict(w.lovelace, {
        version: 1,
        restricted: true,
        careTeam: [doctor.staffMemberId, nurse.staffMemberId, doctor.staffMemberId],
      }).expect(200);
      expect(first.body).toEqual({
        restricted: true,
        careTeam: [doctor.staffMemberId, nurse.staffMemberId],
        version: 2,
      });
      expect(await t.prisma.patientRecordVersion.findMany()).toMatchObject([
        {
          patientId: w.lovelace.id,
          fieldGroup: 'identity',
          before: { restricted: false },
          after: { restricted: true },
          changedBy: accountOf(caller),
        },
      ]);

      const second = await restrict(w.lovelace, {
        version: 2,
        restricted: true,
        careTeam: [nurse.staffMemberId],
      }).expect(200);
      expect(second.body).toMatchObject({ careTeam: [nurse.staffMemberId], version: 3 });
      const rows = await t.prisma.careTeamMember.findMany({ orderBy: { id: 'asc' } });
      expect(rows).toMatchObject([
        { staffMemberId: doctor.staffMemberId, addedBy: accountOf(caller) },
        { staffMemberId: nurse.staffMemberId, removedAt: null },
      ]);
      expect(rows[0]!.removedAt).not.toBeNull();
      expect(await audits('patient:restrict')).toMatchObject([
        { patientId: w.lovelace.id, clinicId: w.north.id, resourceId: w.lovelace.id },
        { patientId: w.lovelace.id },
      ]);
      // The flag did not change the second time, so the history has one row.
      expect(await t.prisma.patientRecordVersion.count()).toBe(1);
    });

    it('does nothing when nothing would change, and refuses an outdated version', async () => {
      caller = w.staff('clinic_admin');
      const same = await restrict(w.lovelace, { version: 1, restricted: false, careTeam: [] });
      expect(same.body).toEqual({ restricted: false, careTeam: [], version: 1 });
      expect(await audits('patient:restrict')).toEqual([]);

      const body = { version: 1, restricted: true, careTeam: [] };
      const answers = await Promise.all([restrict(w.lovelace, body), restrict(w.lovelace, body)]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      const late = await restrict(w.lovelace, { ...body, restricted: false }).expect(409);
      expect(late.body.code).toBe('outdated-version');
    });

    it('refuses somebody who is not staff of this clinic group, and changes nothing', async () => {
      const other = await t.make.staff(w.otherGroup, []);
      caller = w.staff('clinic_admin');
      for (const stranger of [other.staffMember.id, randomUUID()]) {
        const { body } = await restrict(w.lovelace, {
          version: 1,
          restricted: true,
          careTeam: [stranger],
        }).expect(422);
        expect(body.code).toBe('unknown-staff-member');
      }
      await restrict(w.lovelace, { version: 1, restricted: true, careTeam: ['x'] }).expect(400);
      expect(await t.prisma.patient.findUnique({ where: { id: w.lovelace.id } })).toMatchObject({
        restricted: false,
        version: 1,
      });
      expect(await t.prisma.careTeamMember.count()).toBe(0);
    });
  });

  describe('a restricted record', () => {
    const CLINICAL = [
      'visit-note:read',
      'visit-note:create',
      'attachment:read',
      'patient.allergies:read',
      'patient.allergies:update',
      'order:read',
      'order:draft',
      'lab-result:read',
    ] as const;

    /** Lovelace restricted, with one physician on her care team and one nurse who is not. */
    const restricted = async () => {
      const [onTeam, offTeam] = [await hire('physician'), await hire('nurse')];
      caller = w.staff('clinic_admin');
      await restrict(w.lovelace, {
        version: 1,
        restricted: true,
        careTeam: [onTeam.staffMemberId],
      }).expect(200);
      return { onTeam: onTeam.ctx, offTeam: offTeam.ctx };
    };

    it('keeps its clinical parts for the care team', async () => {
      const { onTeam, offTeam } = await restricted();
      for (const permission of CLINICAL) {
        const answer = await access.require(onTeam, db.for(onTeam), w.lovelace.id, permission);
        expect(answer).toMatchObject({ basis: 'clinic', clinicId: w.north.id });
        await expect(
          access.require(offTeam, db.for(offTeam), w.lovelace.id, permission),
        ).rejects.toMatchObject({ status: 403 });
      }

      // The rest of the record stays open to the clinic, with the closed part named.
      caller = offTeam;
      const { body } = await read(w.lovelace).expect(200);
      expect(body).toMatchObject({ identity: { familyName: 'Lovelace' } });
      expect(body.withheld).toEqual(['insurance', 'allergies']);
      caller = onTeam;
      const forTeam = await read(w.lovelace).expect(200);
      expect(forTeam.body.withheld).toEqual(['insurance']);
    });

    it('gives a team member nothing that their role does not', async () => {
      const frontDesk = await hire('front_desk');
      const elsewhere = await hire('physician', w.south);
      caller = w.staff('clinic_admin');
      await restrict(w.lovelace, {
        version: 1,
        restricted: true,
        careTeam: [frontDesk.staffMemberId, elsewhere.staffMemberId],
      }).expect(200);
      for (const { ctx } of [frontDesk, elsewhere]) {
        await expect(
          access.require(ctx, db.for(ctx), w.lovelace.id, 'visit-note:read'),
        ).rejects.toMatchObject({ status: 403 });
      }
    });

    it('is not opened by consent to share, for a clinician at the clinic or elsewhere', async () => {
      const { offTeam } = await restricted();
      await share(w.lovelace);
      const visiting = w.staff('physician', w.south);
      for (const ctx of [offTeam, visiting]) {
        await expect(
          access.require(ctx, db.for(ctx), w.lovelace.id, 'visit-note:read'),
        ).rejects.toMatchObject({ status: 403 });
      }
      // What is not clinical is still shared.
      const basics = await access.require(visiting, db.for(visiting), w.lovelace.id, 'visit:read');
      expect(basics.basis).toBe('sharing');
    });

    it('is opened for reading by break-glass, and the reads carry the grant', async () => {
      const { offTeam } = await restricted();
      caller = offTeam;
      const grant = await open(w.lovelace).expect(201);

      const notes = await access.require(
        offTeam,
        db.for(offTeam),
        w.lovelace.id,
        'visit-note:read',
      );
      expect(notes).toMatchObject({
        basis: 'break-glass',
        audit: { patientId: w.lovelace.id, breakGlassGrantId: grant.body.id },
      });
      await expect(
        access.require(offTeam, db.for(offTeam), w.lovelace.id, 'visit-note:create'),
      ).rejects.toMatchObject({ status: 403 });

      // Their clinic allows the name, the grant allows the allergies, and one entry says both.
      const { body } = await read(w.lovelace).expect(200);
      expect(body.withheld).toEqual(['insurance']);
      expect((await audits('patient:read')).at(-1)).toMatchObject({
        clinicId: w.north.id,
        breakGlassGrantId: grant.body.id,
        outcome: 'allowed',
      });
      // A write at their own clinic is not under the grant.
      await t
        .http()
        .patch(`${PATIENTS}/${w.lovelace.id}/demographics`)
        .send({ version: 2, language: 'es' })
        .expect(200);
      expect(await audits('patient.demographics:update')).toMatchObject([
        { breakGlassGrantId: null },
      ]);
    });

    it('opens again to everyone at the clinic when the restriction is lifted', async () => {
      const { offTeam } = await restricted();
      caller = w.staff('clinic_admin');
      await restrict(w.lovelace, { version: 2, restricted: false, careTeam: [] }).expect(200);
      const notes = await access.require(
        offTeam,
        db.for(offTeam),
        w.lovelace.id,
        'visit-note:read',
      );
      expect(notes.basis).toBe('clinic');
    });
  });
});
