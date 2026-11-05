import type { Allergy, Patient } from '@wardline/db';
import type { Role } from '@wardline/permissions';
import { AllergiesService } from '../../src/modules/patients';
import { Database } from '../../src/platform/database';
import { startApp, type TenantContext, type TestApp } from '../app';
import { makeWorld, type World } from './world';

const PATIENTS = '/api/v1/patients';
const ALLERGIES = '/api/v1/allergies';

const accountOf = (ctx: TenantContext | null) =>
  ctx && 'accountId' in ctx.actor ? ctx.actor.accountId : null;

describe('allergies over HTTP', () => {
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
  const path = (patient: Pick<Patient, 'id'> = w.lovelace) => `${PATIENTS}/${patient.id}/allergies`;
  const penicillin = { substance: 'Penicillin', reaction: 'Rash', severity: 'moderate' };
  const record = (body: object = penicillin, patient: Pick<Patient, 'id'> = w.lovelace) =>
    t.http().post(path(patient)).send(body);
  const wrongPatient = { status: 'entered_in_error', reason: 'Meant for another patient' };
  const voidIt = (id: string, body: object = wrongPatient) =>
    t.http().post(`${ALLERGIES}/${id}/void`).send(body);
  /** Written straight into the table, for tests that are not about recording. */
  const stored = (patient: Patient = w.lovelace, data: Partial<Allergy> = {}) =>
    t.prisma.allergy.create({
      data: {
        clinicGroupId: patient.clinicGroupId,
        patientId: patient.id,
        substance: 'Latex',
        severity: 'unknown',
        ...data,
      },
    });
  const outgrown = {
    substance: 'Pollen',
    status: 'void' as const,
    voidedAt: new Date('2026-11-02T15:00:00Z'),
    voidReason: 'Outgrown',
  };

  describe('recording', () => {
    it('keeps what was typed, with a history row and an audit entry', async () => {
      caller = w.staff('nurse');
      const { body } = await record({ ...penicillin, substance: '  Penicillin ' }).expect(201);
      expect(body).toEqual({
        id: expect.any(String),
        patientId: w.lovelace.id,
        substance: 'Penicillin',
        reaction: 'Rash',
        severity: 'moderate',
        status: 'active',
        recordedAt: expect.any(String),
        recordedBy: accountOf(caller),
        voidedAt: null,
        voidedBy: null,
        voidReason: null,
      });
      expect(await t.prisma.allergy.findMany()).toMatchObject([
        { id: body.id, clinicGroupId: w.group.id, patientId: w.lovelace.id, status: 'active' },
      ]);
      expect(await t.prisma.patientRecordVersion.findMany()).toMatchObject([
        {
          patientId: w.lovelace.id,
          entityType: 'allergy',
          entityId: body.id,
          fieldGroup: 'allergies',
          before: null,
          after: { ...penicillin, status: 'active' },
          changedBy: accountOf(caller),
        },
      ]);
      const [entry] = await audits('patient.allergies:update');
      expect(entry).toMatchObject({
        resourceType: 'allergy',
        resourceId: body.id,
        patientId: w.lovelace.id,
        clinicId: w.north.id,
        actorRoles: ['nurse'],
        fieldGroups: ['allergies'],
        outcome: 'allowed',
        requestId: 'request-by-nurse',
      });
      // Names of field groups only, never what was typed.
      expect(JSON.stringify(entry)).not.toMatch(/Penicillin|Rash/);
    });

    it('takes any text, twice if it is typed twice, and leaves the reaction open', async () => {
      caller = w.staff('physician');
      await record().expect(201);
      await record().expect(201);
      const { body } = await record({ substance: 'zz top 40mg ???', severity: 'unknown' });
      expect(body).toMatchObject({ substance: 'zz top 40mg ???', reaction: null });
      expect(await t.prisma.allergy.count({ where: { status: 'active' } })).toBe(3);
    });

    it('names the wrong fields without repeating them', async () => {
      caller = w.staff('nurse');
      const response = await record({ substance: ' ', severity: 'deadly-secret' }).expect(400);
      const paths = response.body.fields.map((field: { path: string }) => field.path);
      expect(paths.sort()).toEqual(['severity', 'substance']);
      expect(response.text).not.toContain('deadly-secret');
      await record({ ...penicillin, reaction: 'x'.repeat(501) }).expect(400);
      expect(await t.prisma.allergy.count()).toBe(0);
    });

    it('refuses an inactive patient', async () => {
      await t.prisma.patient.update({ where: { id: w.lovelace.id }, data: { status: 'inactive' } });
      caller = w.staff('nurse');
      const response = await record().expect(422);
      expect(response.body.code).toBe('patient-inactive');
      expect(await t.prisma.allergy.count()).toBe(0);
    });

    it('moves the version of the record, and asks for none', async () => {
      caller = w.staff('nurse');
      const version = async () =>
        (await t.prisma.patient.findUniqueOrThrow({ where: { id: w.lovelace.id } })).version;
      const before = await version();
      // Two people who each add an allergy both succeed.
      const answers = await Promise.all([record(), record({ ...penicillin, substance: 'Latex' })]);
      expect(answers.map((answer) => answer.status)).toEqual([201, 201]);
      expect(await version()).toBe(before + 2);

      await voidIt(answers[0]?.body.id).expect(200);
      expect(await version()).toBe(before + 3);
      // A refused void changes nothing, so the version stays.
      await voidIt(answers[0]?.body.id).expect(409);
      expect(await version()).toBe(before + 3);

      // Somebody who read the record before these changes has to read it again.
      const outdated = await t
        .http()
        .patch(`${PATIENTS}/${w.lovelace.id}/demographics`)
        .send({ version: before, language: 'fr' })
        .expect(409);
      expect(outdated.body.code).toBe('outdated-version');
    });

    it('records nothing at all when the audit entry cannot be written', async () => {
      const broken = { ...w.staff('nurse'), sessionId: 'not-a-uuid' };
      const allergies = t.app.get(AllergiesService);
      const request = { substance: 'Penicillin', severity: 'moderate' as const };
      await expect(allergies.record(broken, w.lovelace.id, request)).rejects.toThrow();
      expect(await t.prisma.allergy.count()).toBe(0);
      expect(await t.prisma.patientRecordVersion.count()).toBe(0);
    });
  });

  describe('listing', () => {
    it('shows every allergy, newest first, the voided ones too, and records the read', async () => {
      const latex = await stored();
      const pollen = await stored(w.lovelace, outgrown);
      const eggs = await stored(w.lovelace, { substance: 'Eggs' });
      await stored(w.byron, { substance: 'Shellfish' });

      caller = w.staff('physician');
      const first = await t.http().get(`${path()}?limit=2`).expect(200);
      expect(first.body.items).toMatchObject([
        { id: eggs.id, substance: 'Eggs', status: 'active' },
        { id: pollen.id, status: 'void', voidReason: 'Outgrown' },
      ]);
      const rest = await t.http().get(`${path()}?limit=2&cursor=${first.body.nextCursor}`);
      expect(rest.body).toMatchObject({ items: [{ id: latex.id }], nextCursor: null });
      expect(first.text + rest.text).not.toMatch(/Shellfish/);
      await t.http().get(`${path()}?cursor=bm90LWEtY3Vyc29y`).expect(400);

      expect(await audits('patient.allergies:read')).toMatchObject([
        {
          resourceType: 'allergy',
          resourceIds: [eggs.id, pollen.id],
          patientId: w.lovelace.id,
          clinicId: w.north.id,
          fieldGroups: ['allergies'],
          outcome: 'allowed',
        },
        { resourceIds: [latex.id] },
      ]);
    });
  });

  describe('voiding', () => {
    it('keeps the row, and says who voided it, when and why', async () => {
      const latex = await stored();
      caller = w.staff('physician');
      const { body } = await voidIt(latex.id).expect(200);
      expect(body).toMatchObject({
        id: latex.id,
        substance: 'Latex',
        status: 'entered_in_error',
        voidedAt: expect.any(String),
        voidedBy: accountOf(caller),
        voidReason: 'Meant for another patient',
      });
      expect(await t.prisma.patientRecordVersion.findMany()).toMatchObject([
        {
          entityType: 'allergy',
          entityId: latex.id,
          fieldGroup: 'allergies',
          before: { status: 'active' },
          after: { status: 'entered_in_error', voidReason: 'Meant for another patient' },
          changedBy: accountOf(caller),
        },
      ]);
      expect(await audits('patient.allergies:update')).toMatchObject([
        { resourceType: 'allergy', resourceId: latex.id, patientId: w.lovelace.id },
      ]);

      const again = await voidIt(latex.id, { status: 'void', reason: 'Outgrown' }).expect(409);
      expect(again.body.code).toBe('allergy-not-active');
      expect(await t.prisma.allergy.findUniqueOrThrow({ where: { id: latex.id } })).toMatchObject({
        status: 'entered_in_error',
        voidReason: 'Meant for another patient',
      });
    });

    it('works for an inactive patient too, so that a wrong entry can always be corrected', async () => {
      const latex = await stored();
      await t.prisma.patient.update({ where: { id: w.lovelace.id }, data: { status: 'inactive' } });
      caller = w.staff('nurse');
      const { body } = await voidIt(latex.id).expect(200);
      expect(body.status).toBe('entered_in_error');
    });

    it('needs a reason, and a status other than active', async () => {
      const latex = await stored();
      caller = w.staff('nurse');
      await voidIt(latex.id, { status: 'void' }).expect(400);
      await voidIt(latex.id, { status: 'void', reason: '  ' }).expect(400);
      await voidIt(latex.id, { status: 'active', reason: 'Back again' }).expect(400);
      expect(await t.prisma.allergy.count({ where: { status: 'active' } })).toBe(1);
    });

    it('lets one of two simultaneous voids through', async () => {
      const latex = await stored();
      caller = w.staff('nurse');
      const answers = await Promise.all([
        voidIt(latex.id),
        voidIt(latex.id, { status: 'void', reason: 'Outgrown' }),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      expect(await t.prisma.patientRecordVersion.count()).toBe(1);
      expect(await audits('patient.allergies:update')).toHaveLength(1);
    });

    it('cannot be done in the database either without a reason, and nothing is deleted or rewritten', async () => {
      const latex = await stored();
      const change = { where: { id: latex.id }, data: { status: 'void' as const } };
      await expect(t.prisma.allergy.update(change)).rejects.toThrow();
      const db = t.app.get(Database).for({ clinicGroupId: w.group.id });
      await expect(db.allergy.deleteMany()).rejects.toThrow(/permission denied/);
      for (const data of [
        { substance: 'Pollen' },
        { reaction: 'None' },
        { severity: 'mild' as const },
      ]) {
        await expect(db.allergy.updateMany({ data })).rejects.toThrow(/permission denied/);
      }
      expect(await t.prisma.allergy.findMany()).toMatchObject([{ substance: 'Latex' }]);
      expect(await t.prisma.allergy.findMany()).toMatchObject([{ id: latex.id, status: 'active' }]);
    });
  });

  describe('who may', () => {
    it.each<[Role, boolean]>([
      ['physician', true],
      ['nurse', true],
      ['front_desk', false],
      ['billing', false],
      ['clinic_admin', false],
      ['system_admin', false],
      ['patient', false],
    ])('as %s: list, record and void allowed is %s', async (role, allowed) => {
      const latex = await stored();
      caller = w.as(role);
      const answers = [await t.http().get(path()), await record(), await voidIt(latex.id)];
      expect(answers.map((answer) => answer.status)).toEqual(
        allowed ? [200, 201, 200] : [403, 403, 403],
      );
      if (allowed) return;
      expect(answers.map((answer) => answer.text).join()).not.toMatch(/Latex/);
      expect(await t.prisma.allergy.findMany()).toMatchObject([{ id: latex.id, status: 'active' }]);
      // Refused at the route, before anything about the patient was read.
      const refused = { outcome: 'denied', resourceType: 'route', patientId: null };
      expect(await audits('patient.allergies:read')).toMatchObject([refused]);
      expect(await audits('patient.allergies:update')).toMatchObject([refused, refused]);
    });

    it('refuses a clinician of another clinic, and records it with the patient', async () => {
      const latex = await stored();
      caller = w.staff('nurse', w.south);
      const answers = [await t.http().get(path()), await record(), await voidIt(latex.id)];
      expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403]);
      expect(answers.map((answer) => answer.text).join()).not.toMatch(/Latex/);
      expect(await t.prisma.allergy.findMany()).toMatchObject([{ id: latex.id, status: 'active' }]);
      const refused = { outcome: 'denied', resourceType: 'patient', patientId: w.lovelace.id };
      expect(await t.prisma.auditEvent.findMany({ orderBy: { id: 'asc' } })).toMatchObject([
        { ...refused, action: 'patient.allergies:read' },
        { ...refused, action: 'patient.allergies:update' },
        { ...refused, action: 'patient.allergies:update' },
      ]);
      // Registered at both clinics, so reachable through the caller's own.
      await record(penicillin, w.both).expect(201);
    });

    it('says not found for another clinic group, like for nothing at all', async () => {
      const theirs = await stored(w.foreign);
      caller = w.staff('physician');
      await t.http().get(path(w.foreign)).expect(404);
      const refused = await record(penicillin, w.foreign).expect(404);
      expect(refused.body.code).toBe('patient-not-found');
      const foreign = await voidIt(theirs.id).expect(404);
      const missing = await voidIt(w.group.id).expect(404);
      expect(foreign.body.code).toBe('allergy-not-found');
      expect(missing.body).toEqual({ ...foreign.body, requestId: missing.body.requestId });

      expect(await t.prisma.allergy.findMany()).toMatchObject([
        { id: theirs.id, status: 'active' },
      ]);
      // Every attempt is on record in the caller's group, as the ID that was asked for.
      const attempt = { clinicGroupId: w.group.id, patientId: null, outcome: 'denied' };
      expect(await t.prisma.auditEvent.findMany({ orderBy: { id: 'asc' } })).toMatchObject([
        { ...attempt, resourceType: 'patient', resourceId: w.foreign.id },
        { ...attempt, resourceType: 'patient', resourceId: w.foreign.id },
        { ...attempt, resourceType: 'allergy', resourceId: theirs.id },
        { ...attempt, resourceType: 'allergy', resourceId: w.group.id },
      ]);
    });
  });

  describe('in the rest of the chart', () => {
    it('shows the active ones with the record, to the roles that may read them', async () => {
      const latex = await stored();
      await stored(w.lovelace, outgrown);
      caller = w.staff('nurse');
      const nurse = await t.http().get(`${PATIENTS}/${w.lovelace.id}`).expect(200);
      expect(nurse.body.allergies).toMatchObject([{ id: latex.id, substance: 'Latex' }]);
      expect(nurse.body.allergies).toHaveLength(1);

      caller = w.staff('front_desk');
      const frontDesk = await t.http().get(`${PATIENTS}/${w.lovelace.id}`).expect(200);
      expect(frontDesk.body.withheld).toEqual(['allergies']);
      expect(frontDesk.text).not.toMatch(/Latex|Pollen/);
      expect(await audits('patient:read')).toMatchObject([
        {
          actorRoles: ['nurse'],
          fieldGroups: ['identity', 'contact', 'demographics', 'allergies'],
        },
        {
          actorRoles: ['front_desk'],
          fieldGroups: ['identity', 'contact', 'demographics', 'insurance'],
        },
      ]);
    });

    it('appears in the history, for the same roles', async () => {
      caller = w.staff('physician');
      const { body: added } = await record().expect(201);
      await voidIt(added.id, { status: 'void', reason: 'Outgrown' }).expect(200);
      const history = `${PATIENTS}/${w.lovelace.id}/history`;

      const clinician = await t.http().get(history).expect(200);
      expect(clinician.body.items).toMatchObject([
        {
          entityType: 'allergy',
          entityId: added.id,
          fieldGroup: 'allergies',
          before: { status: 'active' },
          after: { status: 'void', voidReason: 'Outgrown' },
        },
        {
          entityType: 'allergy',
          entityId: added.id,
          fieldGroup: 'allergies',
          before: null,
          after: { ...penicillin, status: 'active' },
        },
      ]);

      caller = w.staff('clinic_admin');
      const admin = await t.http().get(history).expect(200);
      expect(admin.body).toMatchObject({ items: [], nextCursor: null });
      expect(admin.body.withheld).toContain('allergies');
      expect(admin.text).not.toMatch(/Penicillin|Outgrown/);
    });
  });
});
