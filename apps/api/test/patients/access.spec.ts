import { PatientAccess, PatientsService } from '../../src/modules/patients';
import { systemContext } from '../../src/platform/context';
import { Database } from '../../src/platform/database';
import { startApp, type TestApp } from '../app';
import { makeWorld, type World } from './world';

describe('access to one patient', () => {
  let t: TestApp;
  let w: World;
  let db: Database;
  let access: PatientAccess;
  beforeAll(async () => {
    t = await startApp();
    db = t.app.get(Database);
    access = t.app.get(PatientAccess);
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await makeWorld(t);
  });

  it('names the clinic the access applies through', async () => {
    const nurse = w.staff('nurse');
    const grant = await access.require(nurse, db.for(nurse), w.lovelace.id, 'patient:read');
    expect(grant).toMatchObject({
      patientId: w.lovelace.id,
      basis: 'clinic',
      clinicId: w.north.id,
      audit: { patientId: w.lovelace.id, clinicId: w.north.id },
    });
    expect(await t.prisma.auditEvent.count()).toBe(0);
  });

  it('picks the clinic where the person works when the patient has several', async () => {
    const atNorth = w.staff('physician', w.north);
    const atSouth = w.staff('physician', w.south);
    const north = await access.require(atNorth, db.for(atNorth), w.both.id, 'patient:read');
    const south = await access.require(atSouth, db.for(atSouth), w.both.id, 'patient:read');
    expect([north.clinicId, south.clinicId]).toEqual([w.north.id, w.south.id]);
  });

  it('answers for other permissions without recording anything', async () => {
    const billing = w.staff('billing');
    const grant = await access.require(billing, db.for(billing), w.lovelace.id, 'patient:read');
    expect(grant.allows('patient.insurance:read')).toBe(true);
    expect(grant.allows('patient.demographics:read')).toBe(false);
    expect(grant.allows('patient:update')).toBe(false);
    expect(await t.prisma.auditEvent.count()).toBe(0);
  });

  it('counts each role only at its own clinic', async () => {
    const mixed = w.staff('front_desk', w.south);
    Object.assign(mixed.actor, {
      clinicRoles: [
        { clinicId: w.south.id, role: 'front_desk' },
        { clinicId: w.north.id, role: 'physician' },
      ],
    });
    // Lovelace is registered at North, where this person is a physician and not front desk.
    const read = await access.require(mixed, db.for(mixed), w.lovelace.id, 'patient:read');
    expect(read.clinicId).toBe(w.north.id);
    expect(read.allows('patient:update')).toBe(false);
    await expect(
      access.require(mixed, db.for(mixed), w.lovelace.id, 'patient:update'),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('refuses a patient of another clinic, and records who asked for whom', async () => {
    const nurse = w.staff('nurse', w.north);
    await expect(
      access.require(nurse, db.for(nurse), w.byron.id, 'patient.allergies:read'),
    ).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([
      {
        clinicGroupId: w.group.id,
        actorAccountId: 'accountId' in nurse.actor ? nurse.actor.accountId : '',
        actorRoles: ['nurse'],
        action: 'patient.allergies:read',
        resourceType: 'patient',
        resourceId: w.byron.id,
        patientId: w.byron.id,
        outcome: 'denied',
        requestId: 'request-by-nurse',
      },
    ]);
  });

  it('keeps the refusal when the transaction around it rolls back', async () => {
    const frontDesk = w.staff('front_desk', w.south);
    const work = db.transaction(frontDesk, async (tx) => {
      await tx.patient.updateMany({ where: { id: w.lovelace.id }, data: { familyName: 'Lost' } });
      await access.require(frontDesk, tx, w.lovelace.id, 'patient:update');
    });
    await expect(work).rejects.toMatchObject({ status: 403 });
    expect(await t.prisma.patient.count({ where: { familyName: 'Lost' } })).toBe(0);
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([
      { action: 'patient:update', patientId: w.lovelace.id, outcome: 'denied' },
    ]);
  });

  it('says not found for another clinic group, to anyone, and records nothing', async () => {
    const callers = [w.staff('physician'), w.portal(w.foreign), systemContext(w.group.id, 'job')];
    for (const ctx of callers) {
      await expect(
        access.require(ctx, db.for(ctx), w.foreign.id, 'patient:read'),
      ).rejects.toMatchObject({ status: 404, code: 'patient-not-found' });
    }
    expect(await t.prisma.auditEvent.count()).toBe(0);
  });

  it('lets patients reach their own record and nobody else’s', async () => {
    const patient = w.portal(w.lovelace);
    const own = await access.require(patient, db.for(patient), w.lovelace.id, 'patient:read');
    expect(own).toMatchObject({ basis: 'own', audit: { patientId: w.lovelace.id } });
    expect(own.clinicId).toBeUndefined();
    expect(own.allows('patient.contact:update')).toBe(true);
    expect(own.allows('patient.allergies:read')).toBe(false);
    await expect(
      access.require(patient, db.for(patient), w.byron.id, 'patient:read'),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      access.require(patient, db.for(patient), w.lovelace.id, 'patient:update'),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('refuses system admins, and lets jobs act for the system', async () => {
    const operator = w.operator();
    await expect(
      access.require(operator, db.for(operator), w.lovelace.id, 'patient:read'),
    ).rejects.toMatchObject({ status: 403 });
    const job = systemContext(w.group.id, 'reminders');
    const grant = await access.require(job, db.for(job), w.lovelace.id, 'patient.contact:read');
    expect(grant.basis).toBe('system');
  });
});

describe('the audited read, as other domains use it', () => {
  let t: TestApp;
  let w: World;
  let db: Database;
  let patients: PatientsService;
  beforeAll(async () => {
    t = await startApp();
    db = t.app.get(Database);
    patients = t.app.get(PatientsService);
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await makeWorld(t);
  });

  it('shows and records only the groups that were asked for', async () => {
    const billing = w.staff('billing');
    const record = await patients.open(billing, db.for(billing), w.lovelace.id, [
      'identity',
      'demographics',
    ]);
    expect(record.identity).toMatchObject({ familyName: 'Lovelace', dateOfBirth: '1985-12-10' });
    expect(record.demographics).toBeUndefined();
    expect(record.withheld).toEqual(['demographics']);
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([
      {
        action: 'patient:read',
        patientId: w.lovelace.id,
        clinicId: w.north.id,
        fieldGroups: ['identity'],
        outcome: 'allowed',
      },
    ]);
  });

  it('records the read in the caller’s transaction, and as the system for a job', async () => {
    const job = systemContext(w.group.id, 'reminders');
    await db.transaction(job, async (tx) => {
      const record = await patients.open(job, tx, w.byron.id);
      expect(record.withheld).toEqual([]);
      expect(Object.keys(record)).toEqual(
        expect.arrayContaining(['identity', 'demographics', 'clinics']),
      );
    });
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([
      { actorKind: 'system', actorAccountId: null, fieldGroups: ['identity', 'demographics'] },
    ]);
  });

  it('refuses before it reads, and fails when the audit cannot be written', async () => {
    const nurse = w.staff('nurse', w.south);
    await expect(patients.open(nurse, db.for(nurse), w.lovelace.id)).rejects.toMatchObject({
      status: 403,
    });
    const broken = { ...w.staff('nurse'), sessionId: 'not-a-uuid' };
    await expect(patients.open(broken, db.for(broken), w.lovelace.id)).rejects.toThrow();
  });
});
