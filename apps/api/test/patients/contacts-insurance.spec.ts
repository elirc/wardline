import { PatientsService } from '../../src/modules/patients';
import { systemContext } from '../../src/platform/context';
import { Database } from '../../src/platform/database';
import { startApp, type TenantContext, type TestApp } from '../app';
import { makeWorld, type World } from './world';

const NO_CONTACTS = { phone: null, email: null, address: null, emergency: null };

describe('contacts and insurance over HTTP', () => {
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

  const path = (patient: { id: string } = w.lovelace) => `/api/v1/patients/${patient.id}`;
  const audits = (action: string) =>
    t.prisma.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } });
  const history = () => t.prisma.patientRecordVersion.findMany({ orderBy: { id: 'asc' } });
  const put = (kind: string, body: object, patient: { id: string } = w.lovelace) =>
    t
      .http()
      .put(`${path(patient)}/contacts/${kind}`)
      .send(body);

  describe('contacts', () => {
    it('sets a contact of each kind, with history and an audit row', async () => {
      caller = w.staff('front_desk');
      const phone = await put('phone', { version: 1, phone: ' 555-0100 ' }).expect(200);
      expect(phone.body).toMatchObject({
        version: 2,
        contact: { ...NO_CONTACTS, phone: { phone: '555-0100' } },
      });
      await put('email', { version: 2, email: 'Ada@Example.com' }).expect(200);
      const home = {
        line1: '1 Analytical Way',
        city: 'Springfield',
        region: 'IL',
        postalCode: '62701',
      };
      await put('address', { version: 3, ...home }).expect(200);
      const next = { name: 'Charles Example', phone: '555-0101' };
      const { body } = await put('emergency', { version: 4, ...next, relationship: 'friend' });
      expect(body).toMatchObject({
        version: 5,
        contact: {
          phone: { phone: '555-0100' },
          email: { email: 'ada@example.com' },
          address: { ...home, line2: null },
          emergency: { ...next, relationship: 'friend' },
        },
      });

      const [first] = await history();
      const row = await t.prisma.patientContact.findFirstOrThrow({ where: { kind: 'phone' } });
      expect(row).toMatchObject({ clinicGroupId: w.group.id, patientId: w.lovelace.id });
      expect(first).toMatchObject({
        entityType: 'patient-contact',
        entityId: row.id,
        fieldGroup: 'contact',
        before: null,
        after: { phone: '555-0100' },
      });
      const written = await audits('patient.contact:update');
      expect(written).toHaveLength(4);
      expect(written[0]).toMatchObject({
        resourceType: 'patient-contact',
        resourceId: row.id,
        patientId: w.lovelace.id,
        clinicId: w.north.id,
        fieldGroups: ['contact'],
        outcome: 'allowed',
      });
      // Names of field groups only, never what was written.
      expect(JSON.stringify(written)).not.toMatch(/555-01|example|Analytical/i);
    });

    it('replaces the contact of a kind in place, and does nothing when nothing changes', async () => {
      caller = w.staff('front_desk');
      await put('phone', { version: 1, phone: '555-0100' }).expect(200);
      const changed = await put('phone', { version: 2, phone: '555-0102' }).expect(200);
      expect(changed.body).toMatchObject({ version: 3, contact: { phone: { phone: '555-0102' } } });
      const same = await put('phone', { version: 3, phone: '555-0102' }).expect(200);
      expect(same.body.version).toBe(3);
      const stale = await put('phone', { version: 2, phone: '555-0103' }).expect(409);
      expect(stale.body.code).toBe('outdated-version');

      expect(await t.prisma.patientContact.count()).toBe(1);
      expect(await history()).toMatchObject([
        { before: null, after: { phone: '555-0100' } },
        { before: { phone: '555-0100' }, after: { phone: '555-0102' } },
      ]);
    });

    it('keeps a removed contact in the table and out of every answer', async () => {
      caller = w.staff('front_desk');
      await put('phone', { version: 1, phone: '555-0100' }).expect(200);
      const removed = await t.http().delete(`${path()}/contacts/phone?version=2`).expect(200);
      expect(removed.body).toMatchObject({ version: 3, contact: NO_CONTACTS });
      const again = await t.http().delete(`${path()}/contacts/phone?version=3`).expect(404);
      expect(again.body.code).toBe('contact-not-found');
      await t.http().delete(`${path()}/contacts/fax?version=3`).expect(404);
      await t.http().delete(`${path()}/contacts/phone`).expect(400);

      // A new number is a new row. The removed one stays as it was.
      await put('phone', { version: 3, phone: '555-0104' }).expect(200);
      const rows = await t.prisma.patientContact.findMany({ orderBy: { id: 'asc' } });
      expect(rows).toMatchObject([
        { phone: '555-0100', deletedAt: expect.any(Date) },
        { phone: '555-0104', deletedAt: null },
      ]);
      expect((await history())[1]).toMatchObject({
        entityId: rows[0]?.id,
        before: { phone: '555-0100' },
        after: null,
      });
    });

    it('is for the front desk of the clinic and for the patient', async () => {
      caller = w.portal(w.lovelace);
      const own = await put('email', { version: 1, email: 'ada@example.com' }).expect(200);
      expect(own.body.contact.email).toEqual({ email: 'ada@example.com' });
      await put('email', { version: 1, email: 'ada@example.com' }, w.byron).expect(403);

      caller = w.staff('nurse');
      await put('phone', { version: 2, phone: '555-0100' }).expect(403);
      caller = w.staff('front_desk', w.south);
      await put('phone', { version: 2, phone: '555-0100' }).expect(403);
      await put('phone', { version: 1, phone: '555-0100' }, w.foreign).expect(404);
      await t.http().delete(`${path()}/contacts/email?version=2`).expect(403);

      expect(await t.prisma.patientContact.count()).toBe(1);
      const refused = await audits('patient.contact:update');
      expect(refused.filter((row) => row.outcome === 'denied')).toMatchObject([
        { actorKind: 'patient', patientId: w.byron.id },
        { actorRoles: ['nurse'], resourceType: 'route' },
        { actorRoles: ['front_desk'], patientId: w.lovelace.id },
        { actorRoles: ['front_desk'], patientId: null, resourceId: w.foreign.id },
        { actorRoles: ['front_desk'], patientId: w.lovelace.id },
      ]);
    });

    it('shows contacts to every role at the clinic, and to nobody at another', async () => {
      await t.prisma.patientContact.create({
        data: {
          clinicGroupId: w.group.id,
          patientId: w.lovelace.id,
          kind: 'phone',
          phone: '555-0100',
        },
      });
      for (const role of ['physician', 'nurse', 'front_desk', 'billing', 'clinic_admin'] as const) {
        caller = w.staff(role);
        const { body } = await t.http().get(path()).expect(200);
        expect(body.contact).toEqual({ ...NO_CONTACTS, phone: { phone: '555-0100' } });
      }
      caller = w.staff('physician', w.south);
      const refused = await t.http().get(path()).expect(403);
      expect(refused.text).not.toContain('555-0100');
    });

    it('names the wrong fields without repeating them', async () => {
      caller = w.staff('front_desk');
      const phone = await put('phone', { version: 1, phone: 'call-me-maybe' }).expect(400);
      expect(phone.body.fields).toEqual([{ path: 'phone', message: expect.any(String) }]);
      expect(phone.text).not.toContain('maybe');
      await put('email', { version: 1, email: 'not-an-address' }).expect(400);
      await put('address', { version: 1, line1: '1 Analytical Way' }).expect(400);
      await put('phone', { phone: '555-0100' }).expect(400);
      await put('fax', { version: 1, phone: '555-0100' }).expect(404);
      expect(await t.prisma.patientContact.count()).toBe(0);
    });
  });

  describe('insurance', () => {
    const policy = (payer: { id: string }, extra: object = {}) => ({
      version: 1,
      payerId: payer.id,
      memberNumber: 'M-1001',
      priority: 'primary',
      validFrom: '2026-01-01',
      ...extra,
    });
    const add = (body: object, patient: { id: string } = w.lovelace) =>
      t
        .http()
        .post(`${path(patient)}/insurance`)
        .send(body);

    it('adds a policy, with history and an audit row', async () => {
      const payer = await t.make.payer(w.group, { name: 'Northstar Mutual' });
      caller = w.staff('front_desk');
      const { body } = await add(policy(payer)).expect(201);
      expect(body).toMatchObject({
        version: 2,
        insurance: {
          policies: [
            {
              id: expect.any(String),
              payer: { id: payer.id, code: payer.code, name: 'Northstar Mutual' },
              memberNumber: 'M-1001',
              groupNumber: null,
              priority: 'primary',
              validFrom: '2026-01-01',
              validTo: null,
            },
          ],
        },
      });
      const id: string = body.insurance.policies[0].id;
      expect(await history()).toMatchObject([
        {
          entityType: 'insurance-policy',
          entityId: id,
          fieldGroup: 'insurance',
          before: null,
          after: {
            payerId: payer.id,
            memberNumber: 'M-1001',
            validFrom: '2026-01-01',
            validTo: null,
          },
        },
      ]);
      expect(await audits('patient.insurance:update')).toMatchObject([
        {
          resourceType: 'insurance-policy',
          resourceId: id,
          patientId: w.lovelace.id,
          clinicId: w.north.id,
          fieldGroups: ['insurance'],
          outcome: 'allowed',
        },
      ]);
    });

    it('is for the front desk and billing, and hidden from clinicians', async () => {
      const payer = await t.make.payer(w.group);
      await t.make.policy(w.lovelace, payer, { memberNumber: 'M-SECRET' });
      caller = w.staff('billing');
      await add(policy(payer, { priority: 'secondary' })).expect(201);

      for (const role of ['physician', 'nurse', 'clinic_admin'] as const) {
        caller = w.staff(role);
        await add(policy(payer, { version: 2, validFrom: '2031-01-01' })).expect(403);
        const { body, text } = await t.http().get(path()).expect(200);
        expect(body.withheld).toContain('insurance');
        expect(body.insurance).toBeUndefined();
        expect(text).not.toContain('M-SECRET');
      }
      caller = w.staff('billing', w.south);
      await add(policy(payer, { version: 2, validFrom: '2031-01-01' })).expect(403);
      await add(policy(payer), w.foreign).expect(404);

      // Patients read their own policies in the portal, and do not edit them.
      caller = w.portal(w.lovelace);
      const own = await t.http().get(path()).expect(200);
      expect(own.body.insurance.policies).toHaveLength(2);
      await add(policy(payer, { version: 2, validFrom: '2031-01-01' })).expect(403);
      expect(await t.prisma.insurancePolicy.count()).toBe(2);
    });

    it('needs a payer of this clinic group that can still be chosen', async () => {
      const removed = await t.make.payer(w.group, { deletedAt: new Date() });
      const foreign = await t.make.payer(w.otherGroup);
      caller = w.staff('front_desk');
      for (const payer of [removed, foreign, { id: w.group.id }]) {
        const { body } = await add(policy(payer)).expect(422);
        expect(body.code).toBe('unknown-payer');
      }
      const { body } = await add(policy(removed, { validTo: '2025-12-31' })).expect(400);
      expect(body.fields).toEqual([{ path: 'validTo', message: expect.any(String) }]);
      expect(await t.prisma.insurancePolicy.count()).toBe(0);
      const unchanged = await t.prisma.patient.findUniqueOrThrow({ where: { id: w.lovelace.id } });
      expect(unchanged.version).toBe(1);
    });

    it('refuses two policies of one priority on the same day', async () => {
      const payer = await t.make.payer(w.group);
      caller = w.staff('billing');
      const first = await add(policy(payer)).expect(201);
      const id: string = first.body.insurance.policies[0].id;

      const overlap = await add(policy(payer, { version: 2, validFrom: '2026-06-01' }));
      expect(overlap.status).toBe(409);
      expect(overlap.body.code).toBe('overlapping-policy');
      const year = { validFrom: '2025-01-01', validTo: '2026-01-01' };
      await add(policy(payer, { version: 2, ...year })).expect(409);
      // The day before the first one starts is free, and so is the other priority.
      await add(policy(payer, { version: 2, ...year, validTo: '2025-12-31' })).expect(201);
      await add(policy(payer, { version: 3, priority: 'secondary' })).expect(201);

      // Ending the first makes room after its last day, and not on it.
      const patch = (body: object) => t.http().patch(`${path()}/insurance/${id}`).send(body);
      await patch({ version: 4, validTo: '2026-06-30' }).expect(200);
      await add(policy(payer, { version: 5, validFrom: '2026-06-30' })).expect(409);
      await add(policy(payer, { version: 5, validFrom: '2026-07-01' })).expect(201);
      // And the first cannot grow back over its successor.
      const regrown = await patch({ version: 6, validTo: null }).expect(409);
      expect(regrown.body.code).toBe('overlapping-policy');
      const backwards = await patch({ version: 6, validTo: '2025-01-01' }).expect(422);
      expect(backwards.body.code).toBe('invalid-period');
      expect(await t.prisma.insurancePolicy.count()).toBe(4);
    });

    it('lets one of two simultaneous policies for the same days through', async () => {
      const payer = await t.make.payer(w.group);
      caller = w.staff('front_desk');
      const answers = await Promise.all([
        add(policy(payer)),
        add(policy(payer, { memberNumber: 'M-1002' })),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
      expect(await t.prisma.insurancePolicy.count()).toBe(1);
    });

    it('changes a policy, and keeps naming a payer that was removed since', async () => {
      const payer = await t.make.payer(w.group, { name: 'Northstar Mutual' });
      const existing = await t.make.policy(w.lovelace, payer, { memberNumber: 'M-1001' });
      const other = await t.make.policy(w.byron, payer);
      await t.prisma.payer.update({ where: { id: payer.id }, data: { deletedAt: new Date() } });
      caller = w.staff('billing');
      const patch = (id: string, body: object) =>
        t.http().patch(`${path()}/insurance/${id}`).send(body);

      const { body } = await patch(existing.id, {
        version: 1,
        memberNumber: 'M-2002',
        groupNumber: 'G-7',
        priority: 'primary',
      }).expect(200);
      expect(body.insurance.policies).toMatchObject([
        {
          id: existing.id,
          payer: { name: 'Northstar Mutual' },
          memberNumber: 'M-2002',
          groupNumber: 'G-7',
        },
      ]);
      expect(await history()).toMatchObject([
        {
          entityId: existing.id,
          before: { memberNumber: 'M-1001', groupNumber: null },
          after: { memberNumber: 'M-2002', groupNumber: 'G-7' },
        },
      ]);
      // Another patient's policy is not found through this patient.
      const wrong = await patch(other.id, { version: 2, memberNumber: 'M-3003' }).expect(404);
      expect(wrong.body.code).toBe('insurance-policy-not-found');
      await patch(existing.id, { version: 2 }).expect(400);
      // The payer is not among the fields that can change.
      await patch(existing.id, { version: 2, payerId: other.payerId }).expect(400);
    });

    it('keeps a removed policy in the table and out of every answer', async () => {
      const payer = await t.make.payer(w.group);
      const existing = await t.make.policy(w.lovelace, payer);
      caller = w.staff('front_desk');
      const url = `${path()}/insurance/${existing.id}`;
      const { body } = await t.http().delete(`${url}?version=1`).expect(200);
      expect(body).toMatchObject({ version: 2, insurance: { policies: [] } });
      await t.http().delete(`${url}?version=2`).expect(404);
      await t.http().patch(url).send({ version: 2, memberNumber: 'M-9' }).expect(404);

      const row = await t.prisma.insurancePolicy.findUniqueOrThrow({ where: { id: existing.id } });
      expect(row.deletedAt).toEqual(expect.any(Date));
      expect(await history()).toMatchObject([
        { entityId: existing.id, before: { memberNumber: existing.memberNumber }, after: null },
      ]);
      // Its days are free again.
      await add(policy(payer, { version: 2 })).expect(201);
    });
  });

  describe('history of contacts and insurance', () => {
    it('says which contact or policy changed, and hides insurance from a nurse', async () => {
      const payer = await t.make.payer(w.group);
      caller = w.staff('front_desk');
      await put('phone', { version: 1, phone: '555-0100' }).expect(200);
      const next = { name: 'Charles Example', phone: '555-0101' };
      await put('emergency', { version: 2, ...next }).expect(200);
      await put('emergency', { version: 3, ...next, phone: '555-0102' }).expect(200);
      await t.http().delete(`${path()}/contacts/phone?version=4`).expect(200);
      const added = await t
        .http()
        .post(`${path()}/insurance`)
        .send({
          version: 5,
          payerId: payer.id,
          memberNumber: 'M-SECRET',
          priority: 'primary',
          validFrom: '2026-01-01',
        })
        .expect(201);
      const policyId: string = added.body.insurance.policies[0].id;
      const contacts = await t.prisma.patientContact.findMany();
      const idOf = (kind: string) => contacts.find((contact) => contact.kind === kind)?.id;

      const full = await t.http().get(`${path()}/history`).expect(200);
      expect(full.body.items).toMatchObject([
        { fieldGroup: 'insurance', entityType: 'insurance-policy', entityId: policyId },
        // The removed contact is still named by its kind.
        { entityType: 'patient-contact', entityId: idOf('phone'), contactKind: 'phone' },
        {
          entityType: 'patient-contact',
          entityId: idOf('emergency'),
          contactKind: 'emergency',
          before: { phone: '555-0101' },
          after: { phone: '555-0102' },
        },
        { entityId: idOf('emergency'), contactKind: 'emergency', before: null },
        { entityId: idOf('phone'), contactKind: 'phone', after: { phone: '555-0100' } },
      ]);
      expect(full.body.items[0]).not.toHaveProperty('contactKind');

      caller = w.staff('nurse');
      const { body, text } = await t.http().get(`${path()}/history`).expect(200);
      expect(body.withheld).toEqual(['insurance']);
      expect(body.items.map((item: { fieldGroup: string }) => item.fieldGroup)).toEqual([
        'contact',
        'contact',
        'contact',
        'contact',
      ]);
      expect(text).not.toContain('M-SECRET');
      expect(text).not.toContain(policyId);
      const [read] = (await audits('patient.history:read')).slice(-1);
      expect(read).toMatchObject({ actorRoles: ['nurse'], fieldGroups: ['contact'] });
    });
  });

  describe('the policy on the day of a visit', () => {
    let patients: PatientsService;
    let db: Database;
    beforeEach(() => {
      patients = t.app.get(PatientsService);
      db = t.app.get(Database);
    });
    const day = (date: string) => new Date(`${date}T00:00:00Z`);

    it('is the primary one that covered the day, else the secondary, else nothing', async () => {
      const payer = await t.make.payer(w.group, { name: 'Northstar Mutual' });
      const ended = await t.make.policy(w.lovelace, payer, {
        validFrom: day('2025-01-01'),
        validTo: day('2025-12-31'),
      });
      const current = await t.make.policy(w.lovelace, payer, { validFrom: day('2026-03-01') });
      const second = await t.make.policy(w.lovelace, payer, {
        priority: 'secondary',
        validFrom: day('2025-06-01'),
      });
      const removed = { validFrom: day('2024-01-01'), deletedAt: new Date() };
      await t.make.policy(w.lovelace, payer, removed);
      await t.make.policy(w.byron, payer, { validFrom: day('2020-01-01') });

      const billing = w.staff('billing');
      const on = (date: string) =>
        patients.insuranceOn(billing, db.for(billing), w.lovelace.id, date);
      expect((await on('2025-01-01'))?.id).toBe(ended.id);
      expect((await on('2025-12-31'))?.id).toBe(ended.id);
      expect((await on('2026-03-01'))?.id).toBe(current.id);
      expect((await on('2031-08-15'))?.id).toBe(current.id);
      // Between the two primaries only the secondary covers.
      expect((await on('2026-01-15'))?.id).toBe(second.id);
      // The removed policy covered 2024 and does not count.
      expect(await on('2024-06-01')).toBeNull();

      expect(await on('2026-03-01')).toEqual({
        id: current.id,
        payer: { id: payer.id, code: payer.code, name: 'Northstar Mutual' },
        memberNumber: current.memberNumber,
        groupNumber: null,
        priority: 'primary',
        validFrom: '2026-03-01',
        validTo: null,
      });
    });

    it('gives the same answer every time when two policies were written for one day', async () => {
      const payer = await t.make.payer(w.group);
      // Not through the service, which would refuse the second.
      const older = await t.make.policy(w.lovelace, payer, { validFrom: day('2025-01-01') });
      const newer = await t.make.policy(w.lovelace, payer, { validFrom: day('2026-01-01') });
      const billing = w.staff('billing');
      for (let run = 0; run < 3; run += 1) {
        const found = await patients.insuranceOn(
          billing,
          db.for(billing),
          w.lovelace.id,
          '2026-05-05',
        );
        expect(found?.id).toBe(newer.id);
      }
      const before = await patients.insuranceOn(
        billing,
        db.for(billing),
        w.lovelace.id,
        '2025-05-05',
      );
      expect(before?.id).toBe(older.id);
    });

    it('refuses a date that is not one, before reading anything', async () => {
      const billing = w.staff('billing');
      for (const date of ['2026-02-30', '05/05/2026', '2026-05-05T10:00:00Z', '']) {
        await expect(
          patients.insuranceOn(billing, db.for(billing), w.lovelace.id, date),
        ).rejects.toMatchObject({ status: 400, code: 'invalid-date' });
      }
      expect(await audits('patient.insurance:read')).toEqual([]);
    });

    it('is audited as a read of the insurance group, also when there is none', async () => {
      const payer = await t.make.payer(w.group);
      const current = await t.make.policy(w.lovelace, payer);
      const billing = w.staff('billing');
      await patients.insuranceOn(billing, db.for(billing), w.lovelace.id, '2026-05-05');
      await patients.insuranceOn(billing, db.for(billing), w.lovelace.id, '2019-05-05');
      expect(await audits('patient.insurance:read')).toMatchObject([
        {
          resourceType: 'insurance-policy',
          resourceId: current.id,
          patientId: w.lovelace.id,
          clinicId: w.north.id,
          fieldGroups: ['insurance'],
          outcome: 'allowed',
        },
        { resourceId: null, patientId: w.lovelace.id, fieldGroups: ['insurance'] },
      ]);
    });

    it('answers a job, and refuses roles and clinics without the permission', async () => {
      const payer = await t.make.payer(w.group);
      const current = await t.make.policy(w.lovelace, payer);
      const job = systemContext(w.group.id, 'billing');
      const found = await db.transaction(job, (tx) =>
        patients.insuranceOn(job, tx, w.lovelace.id, '2026-05-05'),
      );
      expect(found?.id).toBe(current.id);

      const nurse = w.staff('nurse');
      const elsewhere = w.staff('billing', w.south);
      for (const ctx of [nurse, elsewhere]) {
        await expect(
          patients.insuranceOn(ctx, db.for(ctx), w.lovelace.id, '2026-05-05'),
        ).rejects.toMatchObject({ status: 403 });
      }
      await expect(
        patients.insuranceOn(job, db.for(job), w.foreign.id, '2026-05-05'),
      ).rejects.toMatchObject({ status: 404 });
      const rows = await audits('patient.insurance:read');
      expect(rows.map((row) => row.outcome)).toEqual(['allowed', 'denied', 'denied', 'denied']);
    });
  });

  describe('payers', () => {
    it('lists the payers of the group that can be chosen, by name', async () => {
      const zenith = await t.make.payer(w.group, { name: 'Zenith Health', code: 'ZENITH' });
      const aurora = await t.make.payer(w.group, { name: 'Aurora Cover', code: 'AURORA' });
      await t.make.payer(w.group, { name: 'Gone Assurance', deletedAt: new Date() });
      await t.make.payer(w.otherGroup, { name: 'Foreign Mutual' });

      caller = w.staff('billing');
      const { body } = await t.http().get('/api/v1/payers').expect(200);
      expect(body).toEqual({
        nextCursor: null,
        items: [
          { id: aurora.id, code: 'AURORA', name: 'Aurora Cover' },
          { id: zenith.id, code: 'ZENITH', name: 'Zenith Health' },
        ],
      });
      const first = await t.http().get('/api/v1/payers?limit=1').expect(200);
      expect(first.body.items).toMatchObject([{ name: 'Aurora Cover' }]);
      const rest = await t.http().get(`/api/v1/payers?limit=1&cursor=${first.body.nextCursor}`);
      expect(rest.body).toMatchObject({ items: [{ name: 'Zenith Health' }], nextCursor: null });
    });

    it('is for those who may read insurance', async () => {
      caller = w.staff('front_desk');
      await t.http().get('/api/v1/payers').expect(200);
      caller = w.portal(w.lovelace);
      await t.http().get('/api/v1/payers').expect(200);
      caller = w.staff('nurse');
      await t.http().get('/api/v1/payers').expect(403);
      caller = w.operator();
      await t.http().get('/api/v1/payers').expect(403);
    });
  });
});
