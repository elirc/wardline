import { PatientAccess, PatientsService } from '../../src/modules/patients';
import type { Db } from '@wardline/db';
import { AuditService } from '../../src/platform/audit';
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

  it('says not found for another clinic group, to anyone, and records the attempt', async () => {
    const callers = [w.staff('physician'), w.portal(w.foreign), systemContext(w.group.id, 'job')];
    for (const ctx of callers) {
      await expect(
        access.require(ctx, db.for(ctx), w.foreign.id, 'patient:read'),
      ).rejects.toMatchObject({ status: 404, code: 'patient-not-found' });
    }
    // In the caller's own group, with the ID that was asked for, and not as a patient.
    const attempt = {
      clinicGroupId: w.group.id,
      action: 'patient:read',
      resourceType: 'patient',
      resourceId: w.foreign.id,
      patientId: null,
      outcome: 'denied',
    };
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([attempt, attempt, attempt]);
  });

  it('keeps to the caller’s clinic group whatever client it is given', async () => {
    // A job that walks every group has a client that sees them all.
    const everything = db.unscoped;
    const job = systemContext(w.group.id, 'job');
    const sameId = w.portal(w.foreign);
    for (const ctx of [job, sameId, w.staff('physician')]) {
      await expect(
        access.require(ctx, everything, w.foreign.id, 'patient:read'),
      ).rejects.toMatchObject({ status: 404, code: 'patient-not-found' });
      await expect(
        t.app.get(PatientsService).open(ctx, everything, w.foreign.id),
      ).rejects.toMatchObject({ status: 404 });
    }
    const own = await access.require(job, everything, w.lovelace.id, 'patient:read');
    expect(own.basis).toBe('system');

    const rows = await t.prisma.auditEvent.findMany();
    expect(rows).toHaveLength(6);
    expect(rows.map((row) => row.clinicGroupId)).toEqual(Array(6).fill(w.group.id));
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

  it('records a read made in a transaction when that has ended, as the system for a job', async () => {
    const job = systemContext(w.group.id, 'reminders');
    await db.transaction(job, async (tx) => {
      const record = await patients.open(job, tx, w.byron.id);
      expect(await t.prisma.auditEvent.count()).toBe(0);
      expect(record.withheld).toEqual([]);
      expect(Object.keys(record)).toEqual(
        expect.arrayContaining(['identity', 'demographics', 'clinics']),
      );
    });
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([
      {
        actorKind: 'system',
        actorAccountId: null,
        fieldGroups: ['identity', 'contact', 'demographics', 'insurance', 'allergies'],
      },
    ]);
  });

  it('keeps the record of a read when the transaction around it rolls back', async () => {
    const nurse = w.staff('nurse');
    // What booking will do: read the patient, then fail and name them in the error.
    const work = db.transaction(nurse, async (tx) => {
      await tx.patient.updateMany({ where: { id: w.lovelace.id }, data: { familyName: 'Lost' } });
      const { identity } = await patients.open(nurse, tx, w.lovelace.id);
      throw new Error(`No slot for ${identity?.givenName}`);
    });
    await expect(work).rejects.toThrow('No slot for Ada');
    expect(await t.prisma.patient.count({ where: { familyName: 'Lost' } })).toBe(0);
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([
      { action: 'patient:read', patientId: w.lovelace.id, outcome: 'allowed' },
    ]);
  });

  it('saves nothing when a read in the transaction cannot be recorded', async () => {
    const broken = { ...w.staff('nurse'), sessionId: 'not-a-uuid' };
    const work = db.transaction(broken, async (tx) => {
      await tx.patient.updateMany({ where: { id: w.lovelace.id }, data: { familyName: 'Saved' } });
      return patients.open(broken, tx, w.lovelace.id);
    });
    await expect(work).rejects.toThrow();
    // The entry is the last write of the transaction, so the two stand or fall together.
    expect(await t.prisma.patient.count({ where: { familyName: 'Saved' } })).toBe(0);
    expect(await t.prisma.auditEvent.count()).toBe(0);
  });

  it('keeps a refusal that the caller caught, when the transaction commits', async () => {
    const frontDesk = w.staff('front_desk', w.south);
    await db.transaction(frontDesk, async (tx) => {
      const refused = t.app
        .get(PatientAccess)
        .require(frontDesk, tx, w.lovelace.id, 'patient:update');
      await expect(refused).rejects.toMatchObject({ status: 403 });
      await tx.patient.updateMany({ where: { id: w.byron.id }, data: { familyName: 'Kept' } });
    });
    expect(await t.prisma.patient.count({ where: { familyName: 'Kept' } })).toBe(1);
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([
      { action: 'patient:update', patientId: w.lovelace.id, outcome: 'denied' },
    ]);
  });

  it('tries every held entry when one of them fails', async () => {
    const nurse = w.staff('nurse');
    const broken = { ...nurse, sessionId: 'not-a-uuid' };
    const work = db.transaction(nurse, async (tx) => {
      await patients.open(broken, tx, w.both.id);
      await patients.open(nurse, tx, w.lovelace.id);
      await tx.patient.updateMany({ where: { id: w.lovelace.id }, data: { familyName: 'Saved' } });
    });
    await expect(work).rejects.toThrow();
    expect(await t.prisma.patient.count({ where: { familyName: 'Saved' } })).toBe(0);
    // The first entry cannot be written. The second is, and the caller still gets the error.
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([
      { action: 'patient:read', patientId: w.lovelace.id, outcome: 'allowed' },
    ]);
  });

  it('refuses to hold an entry for a transaction that has ended or is not its own', async () => {
    const audit = t.app.get(AuditService);
    const nurse = w.staff('nurse');
    const entry = { action: 'patient:read', resourceType: 'patient' } as const;
    let ended: Db | undefined;
    await db.transaction(nurse, async (tx) => {
      ended = tx;
    });
    // Such as a promise that nobody awaited. It must not look as if it had been written.
    await expect(audit.recordAlways(nurse, ended!, entry)).rejects.toThrow(/has ended/);

    // A transaction of the client that sees every group is rolled back without us knowing.
    const foreign = db.unscoped.$transaction((tx) => audit.recordAlways(nurse, tx, entry));
    await expect(foreign).rejects.toThrow(/Database\.transaction/);
    expect(await t.prisma.auditEvent.count()).toBe(0);

    await audit.recordAlways(nurse, db.for(nurse), entry);
    expect(await t.prisma.auditEvent.count()).toBe(1);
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
