import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ATTACHMENT_MAX_BYTES } from '@wardline/contracts';
import type { Patient } from '@wardline/db';
import type { Role } from '@wardline/permissions';
import { AttachmentsService } from '../../src/modules/patients';
import { Database } from '../../src/platform/database';
import { ENV, type Env } from '../../src/platform/env';
import { startApp, type TenantContext, type TestApp } from '../app';
import { makeWorld, type World } from './world';

const PATIENTS = '/api/v1/patients';
const ATTACHMENTS = '/api/v1/attachments';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< >>\nendobj\ntrailer\n<< >>\n%%EOF\n');
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(24, 7),
]);
const HTML = Buffer.from('<html><script>alert("not a scan")</script></html>');

const accountOf = (ctx: TenantContext | null) =>
  ctx && 'accountId' in ctx.actor ? ctx.actor.accountId : null;

describe('attachments over HTTP', () => {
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
  const path = (patient: Pick<Patient, 'id'> = w.lovelace) =>
    `${PATIENTS}/${patient.id}/attachments`;
  const upload = (bytes = PDF, name = 'referral.pdf', patient: Pick<Patient, 'id'> = w.lovelace) =>
    t.http().post(path(patient)).attach('file', bytes, name);
  const content = (id: string) => t.http().get(`${ATTACHMENTS}/${id}/content`).responseType('blob');
  const voidIt = (id: string, body: object = { reason: 'Scanned twice' }) =>
    t.http().post(`${ATTACHMENTS}/${id}/void`).send(body);
  /** The names of the files on the volume for one clinic group. Each test has groups of its own. */
  const filesOf = (group: { id: string } = w.group) =>
    readdir(join(t.app.get<Env>(ENV).FILES_DIR, group.id)).catch(() => [] as string[]);
  const nothingKept = async () => {
    expect(await t.prisma.attachment.count()).toBe(0);
    expect(await t.prisma.patientRecordVersion.count()).toBe(0);
    expect(await filesOf()).toEqual([]);
  };

  describe('uploading', () => {
    it('keeps the file under a key of its own, with a row, history and an audit entry', async () => {
      caller = w.staff('nurse');
      const { body } = await upload().expect(201);
      expect(body).toEqual({
        id: expect.any(String),
        patientId: w.lovelace.id,
        fileName: 'referral.pdf',
        contentType: 'application/pdf',
        sizeBytes: PDF.length,
        status: 'active',
        uploadedAt: expect.any(String),
        uploadedBy: accountOf(caller),
        voidedAt: null,
        voidedBy: null,
        voidReason: null,
      });

      const [name, ...others] = await filesOf();
      expect(others).toEqual([]);
      expect(name).toMatch(UUID);
      const stored = await t.prisma.attachment.findUniqueOrThrow({ where: { id: body.id } });
      expect(stored).toMatchObject({
        clinicGroupId: w.group.id,
        storageKey: `${w.group.id}/${name}`,
        sha256: createHash('sha256').update(PDF).digest('hex'),
      });
      const kept = await readFile(join(t.app.get<Env>(ENV).FILES_DIR, stored.storageKey));
      expect(kept.equals(PDF)).toBe(true);

      expect(await t.prisma.patientRecordVersion.findMany()).toMatchObject([
        {
          patientId: w.lovelace.id,
          entityType: 'attachment',
          entityId: body.id,
          fieldGroup: 'attachments',
          before: null,
          after: {
            fileName: 'referral.pdf',
            contentType: 'application/pdf',
            sizeBytes: PDF.length,
            status: 'active',
          },
          changedBy: accountOf(caller),
        },
      ]);
      const [entry] = await audits('attachment:create');
      expect(entry).toMatchObject({
        resourceType: 'attachment',
        resourceId: body.id,
        patientId: w.lovelace.id,
        clinicId: w.north.id,
        actorRoles: ['nurse'],
        outcome: 'allowed',
      });
      expect(JSON.stringify(entry)).not.toMatch(/referral/);
    });

    it('goes by what the file contains, not by its name or the type it claims', async () => {
      caller = w.staff('physician');
      const scan = await t
        .http()
        .post(path())
        .attach('file', PNG, { filename: 'scan.pdf', contentType: 'application/pdf' })
        .expect(201);
      expect(scan.body).toMatchObject({ fileName: 'scan.pdf.png', contentType: 'image/png' });

      const page = await t
        .http()
        .post(path())
        .attach('file', HTML, { filename: 'report.pdf', contentType: 'application/pdf' })
        .expect(415);
      expect(page.body.code).toBe('unsupported-file-type');
      await upload(Buffer.from('GIF89a'), 'photo.png').expect(415);
      await upload(Buffer.alloc(0), 'empty.pdf').expect(415);
      expect(await t.prisma.attachment.count()).toBe(1);
      expect(await filesOf()).toHaveLength(1);
    });

    it('never uses the name it was given as a path', async () => {
      caller = w.staff('nurse');
      const climbing = await upload(PDF, '../../../climb.pdf').expect(201);
      expect(climbing.body.fileName).toBe('climb.pdf');
      const accented = await upload(PDF, 'résumé médical.pdf').expect(201);
      expect(accented.body.fileName).toBe('résumé médical.pdf');
      const names = await filesOf();
      expect(names).toHaveLength(2);
      for (const name of names) expect(name).toMatch(UUID);
    });

    it('stops at the size limit and keeps nothing', async () => {
      caller = w.staff('nurse');
      const tooLarge = Buffer.concat([PDF, Buffer.alloc(ATTACHMENT_MAX_BYTES + 1 - PDF.length)]);
      const response = await upload(tooLarge).expect(413);
      expect(response.body).toMatchObject({ status: 413, code: 'file-too-large' });
      await nothingKept();
    });

    it('takes one file part and nothing else', async () => {
      caller = w.staff('nurse');
      const json = await t.http().post(path()).send({ file: 'referral.pdf' }).expect(400);
      expect(json.body.code).toBe('invalid-upload');
      await t.http().post(path()).attach('scan', PDF, 'referral.pdf').expect(400);
      await t
        .http()
        .post(path())
        .attach('file', PDF, 'one.pdf')
        .attach('file', PDF, 'two.pdf')
        .expect(400);
      await t
        .http()
        .post(path())
        .field('note', 'see page 2')
        .attach('file', PDF, 'one.pdf')
        .expect(400);
      await nothingKept();
    });

    it('removes the file again when the row cannot be written', async () => {
      const broken = { ...w.staff('nurse'), sessionId: 'not-a-uuid' };
      const attachments = t.app.get(AttachmentsService);
      const file = { originalname: 'referral.pdf', buffer: PDF };
      await expect(attachments.upload(broken, w.lovelace.id, file)).rejects.toThrow();
      await nothingKept();
    });

    it('keeps the file when the upload fails after its row was saved', async () => {
      caller = w.staff('nurse');
      const database = t.app.get(Database);
      const transaction = database.transaction.bind(database);
      // As when the connection breaks while the commit is being confirmed.
      const lost = jest.spyOn(database, 'transaction').mockImplementationOnce(async (ctx, work) => {
        await transaction(ctx, work);
        throw new Error('the connection was lost');
      });
      try {
        await upload().expect(500);
      } finally {
        lost.mockRestore();
      }
      const [row] = await t.prisma.attachment.findMany();
      const { body } = await content(row?.id ?? '').expect(200);
      expect(Buffer.from(body).equals(PDF)).toBe(true);
    });

    it('refuses an inactive patient', async () => {
      await t.prisma.patient.update({ where: { id: w.lovelace.id }, data: { status: 'inactive' } });
      caller = w.staff('nurse');
      const response = await upload().expect(422);
      expect(response.body.code).toBe('patient-inactive');
      await nothingKept();
    });
  });

  describe('reading', () => {
    it('lists what is known about each file, newest first', async () => {
      caller = w.staff('nurse');
      const { body: first } = await upload().expect(201);
      const { body: second } = await upload(PNG, 'x-ray.png').expect(201);
      caller = w.staff('physician');
      const page = await t.http().get(`${path()}?limit=1`).expect(200);
      expect(page.body.items).toEqual([second]);
      const rest = await t.http().get(`${path()}?limit=1&cursor=${page.body.nextCursor}`);
      expect(rest.body).toEqual({ items: [first], nextCursor: null });
      expect(await audits('attachment:read')).toMatchObject([
        {
          resourceType: 'attachment',
          resourceIds: [second.id],
          patientId: w.lovelace.id,
          clinicId: w.north.id,
          actorRoles: ['physician'],
        },
        { resourceIds: [first.id] },
      ]);
    });

    it('sends the file as a download that a browser will not look into', async () => {
      caller = w.staff('nurse');
      const { body: pdf } = await upload().expect(201);
      const { body: disguised } = await upload(PNG, 'page.html').expect(201);

      caller = w.staff('physician');
      const response = await content(pdf.id).expect(200);
      expect(Buffer.from(response.body).equals(PDF)).toBe(true);
      expect(response.headers).toMatchObject({
        'content-type': 'application/pdf',
        'content-length': String(PDF.length),
        'content-disposition': 'attachment; filename="referral.pdf"',
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      });
      // It was sent as a page. The type and the ending are those of what it contains.
      expect(disguised.fileName).toBe('page.html.png');
      const image = await content(disguised.id).expect(200);
      expect(image.headers['content-type']).toBe('image/png');
      expect(image.headers['content-disposition']).toBe('attachment; filename="page.html.png"');

      expect(await audits('attachment:read')).toMatchObject([
        {
          resourceType: 'attachment',
          resourceId: pdf.id,
          resourceIds: [],
          patientId: w.lovelace.id,
          clinicId: w.north.id,
          actorRoles: ['physician'],
          outcome: 'allowed',
        },
        { resourceId: disguised.id },
      ]);
    });
  });

  describe('voiding', () => {
    it('is for the person who uploaded it, and keeps the row and the file', async () => {
      const uploader = w.staff('nurse');
      caller = uploader;
      const { body: file } = await upload().expect(201);

      caller = w.staff('nurse');
      await voidIt(file.id).expect(403);
      caller = w.staff('physician');
      await voidIt(file.id).expect(403);
      expect(await audits('attachment:void')).toMatchObject([
        { resourceId: file.id, patientId: w.lovelace.id, outcome: 'denied' },
        { resourceId: file.id, patientId: w.lovelace.id, outcome: 'denied' },
      ]);

      caller = uploader;
      await voidIt(file.id, {}).expect(400);
      const { body } = await voidIt(file.id).expect(200);
      expect(body).toMatchObject({
        id: file.id,
        status: 'void',
        voidedAt: expect.any(String),
        voidedBy: accountOf(uploader),
        voidReason: 'Scanned twice',
      });
      const [, change] = await t.prisma.patientRecordVersion.findMany({ orderBy: { id: 'asc' } });
      expect(change).toMatchObject({
        entityType: 'attachment',
        entityId: file.id,
        fieldGroup: 'attachments',
        before: { status: 'active' },
        after: { status: 'void', voidReason: 'Scanned twice' },
      });
      expect(await audits('attachment:void')).toHaveLength(3);

      const again = await voidIt(file.id).expect(409);
      expect(again.body.code).toBe('attachment-not-active');
      // Off the chart, and still there for whoever has to look into it later.
      const gone = await content(file.id).expect(410);
      expect(gone.headers['content-type']).toMatch(/problem\+json/);
      expect(await filesOf()).toHaveLength(1);
      const list = await t.http().get(path()).expect(200);
      expect(list.body.items).toMatchObject([{ id: file.id, status: 'void' }]);
    });

    it('cannot be done in the database either without a reason, and nothing is deleted', async () => {
      caller = w.staff('nurse');
      const { body: file } = await upload().expect(201);
      const change = { where: { id: file.id }, data: { status: 'void' as const } };
      await expect(t.prisma.attachment.update(change)).rejects.toThrow();
      const db = t.app.get(Database).for({ clinicGroupId: w.group.id });
      await expect(db.attachment.deleteMany()).rejects.toThrow(/permission denied/);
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
    ])('as %s: upload, list, read and void allowed is %s', async (role, allowed) => {
      caller = w.staff('nurse');
      const { body: existing } = await upload().expect(201);

      caller = w.as(role);
      const own = await upload(PNG, 'x-ray.png');
      // Voiding is for the uploader, so the roles that may upload void their own file.
      const target = allowed ? own.body.id : existing.id;
      const answers = [
        own,
        await t.http().get(path()),
        await content(target),
        await voidIt(target),
      ];
      expect(answers.map((answer) => answer.status)).toEqual(
        allowed ? [201, 200, 200, 200] : [403, 403, 403, 403],
      );
      if (allowed) return;
      expect(await filesOf()).toHaveLength(1);
      expect(await t.prisma.attachment.findMany()).toMatchObject([
        { id: existing.id, status: 'active' },
      ]);
      // Refused at the route, before anything about the patient was read.
      const refused = { outcome: 'denied', resourceType: 'route', patientId: null };
      expect(await t.prisma.auditEvent.findMany({ where: { outcome: 'denied' } })).toMatchObject([
        refused,
        refused,
        refused,
        refused,
      ]);
    });

    it('checks the patient on every route, the content too', async () => {
      const uploader = w.staff('nurse');
      caller = uploader;
      const { body: file } = await upload().expect(201);

      caller = w.staff('nurse', w.south);
      const answers = [
        await upload(PNG, 'x-ray.png'),
        await t.http().get(path()),
        await content(file.id),
        await voidIt(file.id),
      ];
      expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403, 403]);
      expect(Buffer.from(answers[2]?.body ?? '').includes(PDF)).toBe(false);
      expect(await filesOf()).toHaveLength(1);
      const refused = { outcome: 'denied', resourceType: 'patient', patientId: w.lovelace.id };
      expect(
        await t.prisma.auditEvent.findMany({
          where: { outcome: 'denied' },
          orderBy: { id: 'asc' },
        }),
      ).toMatchObject([
        { ...refused, action: 'attachment:create' },
        { ...refused, action: 'attachment:read' },
        { ...refused, action: 'attachment:read' },
        { ...refused, action: 'attachment:void' },
      ]);

      // The uploader has moved to another clinic since. The file is no longer theirs to reach.
      const moved = w.staff('nurse', w.south);
      Object.assign(moved.actor, { accountId: accountOf(uploader) });
      caller = moved;
      await content(file.id).expect(403);
      await voidIt(file.id).expect(403);
    });

    it('says not found for another clinic group, like for nothing at all', async () => {
      const theirs = await t.prisma.attachment.create({
        data: {
          clinicGroupId: w.otherGroup.id,
          patientId: w.foreign.id,
          fileName: 'theirs.pdf',
          contentType: 'application/pdf',
          sizeBytes: PDF.length,
          sha256: 'none',
          storageKey: `${w.otherGroup.id}/${w.foreign.id}`,
        },
      });
      caller = w.staff('physician');
      await upload(PDF, 'referral.pdf', w.foreign).expect(404);
      await t.http().get(path(w.foreign)).expect(404);
      const foreign = await content(theirs.id).expect(404);
      const missing = await content(w.group.id).expect(404);
      expect(JSON.parse(Buffer.from(foreign.body).toString())).toMatchObject({
        code: 'attachment-not-found',
      });
      expect(foreign.headers['content-length']).toBe(missing.headers['content-length']);
      await voidIt(theirs.id).expect(404);

      expect(await filesOf()).toEqual([]);
      expect(await filesOf(w.otherGroup)).toEqual([]);
      // Every attempt is on record in the caller's group, as the ID that was asked for.
      const attempt = { clinicGroupId: w.group.id, patientId: null, outcome: 'denied' };
      expect(await t.prisma.auditEvent.findMany({ orderBy: { id: 'asc' } })).toMatchObject([
        { ...attempt, resourceType: 'patient', resourceId: w.foreign.id },
        { ...attempt, resourceType: 'patient', resourceId: w.foreign.id },
        { ...attempt, resourceType: 'attachment', resourceId: theirs.id },
        { ...attempt, resourceType: 'attachment', resourceId: w.group.id },
        { ...attempt, resourceType: 'attachment', resourceId: theirs.id },
      ]);
    });
  });

  describe('in the history', () => {
    it('appears for the roles that may read attachments, and is named as withheld for the rest', async () => {
      caller = w.staff('physician');
      const { body: file } = await upload().expect(201);
      await voidIt(file.id).expect(200);
      const history = `${PATIENTS}/${w.lovelace.id}/history`;

      const clinician = await t.http().get(history).expect(200);
      expect(clinician.body.withheld).toEqual(['insurance']);
      expect(clinician.body.items).toMatchObject([
        {
          entityType: 'attachment',
          entityId: file.id,
          fieldGroup: 'attachments',
          after: { status: 'void', voidReason: 'Scanned twice' },
        },
        { entityType: 'attachment', entityId: file.id, after: { fileName: 'referral.pdf' } },
      ]);
      expect(await audits('patient.history:read')).toMatchObject([
        { fieldGroups: ['attachments'] },
      ]);

      caller = w.staff('front_desk');
      const frontDesk = await t.http().get(history).expect(200);
      expect(frontDesk.body).toMatchObject({ items: [], withheld: ['allergies', 'attachments'] });
      expect(frontDesk.text).not.toMatch(/referral|Scanned/);
    });
  });
});
