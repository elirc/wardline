import type { StaffRole } from '@wardline/db';
import { Database } from '../../src/platform/database';
import { startApp, type TenantContext, type TestApp } from '../app';
import { makeWorld, type World } from './world';

const PATIENTS = '/api/v1/patients';

const accountOf = (ctx: TenantContext | null) =>
  ctx && 'accountId' in ctx.actor ? ctx.actor.accountId : null;

describe('the patient register over HTTP', () => {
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
  const search = (body: object) => t.http().post(`${PATIENTS}/search`).send(body);
  const newPatient = () => ({
    clinicId: w.north.id,
    givenName: 'Grace',
    familyName: 'Hopper',
    dateOfBirth: '1976-12-09',
    sex: 'female',
    language: 'en',
  });

  describe('search', () => {
    it('spans the group for the front desk, in name order, and shows the summary only', async () => {
      caller = w.staff('front_desk');
      const { body } = await search({ query: 'ada' }).expect(200);
      expect(body).toEqual({
        nextCursor: null,
        items: [
          {
            id: w.byron.id,
            recordNumber: w.byron.recordNumber,
            name: 'Ada Byron',
            dateOfBirth: '1985-12-10',
            clinicNames: ['South'],
          },
          {
            id: w.both.id,
            recordNumber: w.both.recordNumber,
            name: 'Ada King',
            dateOfBirth: '1985-12-10',
            clinicNames: ['North', 'South'],
          },
          {
            id: w.lovelace.id,
            recordNumber: w.lovelace.recordNumber,
            name: 'Ada Lovelace',
            dateOfBirth: '1985-12-10',
            clinicNames: ['North'],
          },
        ],
      });
      expect(await audits('patient:search')).toMatchObject([
        {
          clinicGroupId: w.group.id,
          actorRoles: ['front_desk'],
          resourceType: 'patient',
          resourceIds: [w.byron.id, w.both.id, w.lovelace.id],
          outcome: 'allowed',
          requestId: 'request-by-front_desk',
        },
      ]);
    });

    it.each(['billing', 'clinic_admin'] as const)(
      'shows %s only patients of their own clinics',
      async (role) => {
        caller = w.staff(role, w.south);
        const { body } = await search({ dateOfBirth: '1985-12-10' }).expect(200);
        expect(body.items.map((item: { name: string }) => item.name)).toEqual([
          'Ada Byron',
          'Ada King',
        ]);
      },
    );

    it('matches every word, parts of words, preferred names and record numbers', async () => {
      caller = w.staff('nurse');
      const names = async (body: object) => {
        const response = await search(body).expect(200);
        return response.body.items.map((item: { name: string }) => item.name);
      };
      expect(await names({ query: 'LOVE ad' })).toEqual(['Ada Lovelace']);
      expect(await names({ query: 'countess' })).toEqual(['Ada Lovelace']);
      expect(await names({ query: 'ada', dateOfBirth: '1999-01-01' })).toEqual([]);
      expect(await names({ recordNumber: w.byron.recordNumber.toLowerCase() })).toEqual([
        'Ada Byron',
      ]);
      // A wildcard is a character like any other, not a way to list everybody.
      expect(await names({ query: '%%' })).toEqual([]);
      expect(await names({ query: 'a_a' })).toEqual([]);
    });

    it('continues from a cursor', async () => {
      caller = w.staff('physician');
      const first = await search({ query: 'ada', limit: 2 }).expect(200);
      expect(first.body.items).toHaveLength(2);
      const rest = await search({ query: 'ada', limit: 2, cursor: first.body.nextCursor });
      expect(rest.body).toMatchObject({ items: [{ name: 'Ada Lovelace' }], nextCursor: null });
      await search({ query: 'ada', cursor: 'bm90LWEtY3Vyc29y' }).expect(400);
    });

    it('needs something to search for', async () => {
      caller = w.staff('front_desk');
      const { body } = await search({}).expect(400);
      expect(body.code).toBe('invalid-request');
      await search({ query: 'a' }).expect(400);
    });

    it('refuses system admins and patients, and records it', async () => {
      caller = w.operator();
      await search({ query: 'ada' }).expect(403);
      caller = w.portal(w.lovelace);
      await search({ query: 'ada' }).expect(403);
      expect(await audits('patient:search')).toMatchObject([
        { outcome: 'denied', resourceType: 'route', resourceIds: [] },
        { outcome: 'denied', resourceType: 'route', resourceIds: [] },
      ]);
    });
  });

  describe('registering', () => {
    it('creates the patient at the clinic, with history, audit rows and an event', async () => {
      caller = w.staff('front_desk');
      const { body } = await t
        .http()
        .post(PATIENTS)
        .send({ ...newPatient(), preferredName: ' Amazing Grace ' })
        .expect(201);
      expect(body).toEqual({
        id: expect.any(String),
        status: 'active',
        version: 1,
        restricted: false,
        clinics: [{ id: w.north.id, name: 'North' }],
        identity: {
          recordNumber: expect.stringMatching(/^P\d{8}$/),
          givenName: 'Grace',
          familyName: 'Hopper',
          preferredName: 'Amazing Grace',
          dateOfBirth: '1976-12-09',
        },
        contact: { phone: null, email: null, address: null, emergency: null },
        demographics: { sex: 'female', language: 'en' },
        insurance: { policies: [] },
        withheld: ['allergies'],
      });

      const stored = await t.prisma.patient.findUniqueOrThrow({
        where: { id: body.id },
        include: { clinics: true, versions: { orderBy: { id: 'asc' } } },
      });
      expect(stored.clinicGroupId).toBe(w.group.id);
      expect(stored.clinics.map((row) => row.clinicId)).toEqual([w.north.id]);
      expect(stored.versions).toMatchObject([
        { fieldGroup: 'identity', before: null, after: body.identity },
        { fieldGroup: 'demographics', before: null, after: body.demographics },
      ]);
      expect(await audits('patient:create')).toMatchObject([
        {
          patientId: body.id,
          resourceId: body.id,
          clinicId: w.north.id,
          actorRoles: ['front_desk'],
          fieldGroups: ['identity', 'demographics'],
          outcome: 'allowed',
        },
      ]);
      // The answer shows the new record, which is a read.
      expect(await audits('patient:read')).toMatchObject([
        { patientId: body.id, fieldGroups: ['identity', 'contact', 'demographics', 'insurance'] },
      ]);
      expect(await t.prisma.outboxEvent.findMany()).toMatchObject([
        {
          type: 'patient.registered',
          clinicGroupId: w.group.id,
          payload: { patientId: body.id, clinicId: w.north.id },
        },
      ]);
    });

    it('is for the front desk, and only at their own clinic', async () => {
      caller = w.staff('nurse');
      await t.http().post(PATIENTS).send(newPatient()).expect(403);
      caller = w.staff('front_desk', w.south);
      await t.http().post(PATIENTS).send(newPatient()).expect(403);
      expect(await t.prisma.patient.count({ where: { familyName: 'Hopper' } })).toBe(0);
      const refused = await audits('patient:create');
      expect(refused).toHaveLength(2);
      expect(refused).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ outcome: 'denied', resourceType: 'route', clinicId: null }),
          expect.objectContaining({ outcome: 'denied', clinicId: w.north.id, actorRoles: [] }),
        ]),
      );
    });

    it('asks before registering the same name and date of birth twice', async () => {
      caller = w.staff('front_desk');
      const again = {
        ...newPatient(),
        givenName: 'ADA',
        familyName: 'byron',
        dateOfBirth: '1985-12-10',
      };
      const { body } = await t.http().post(PATIENTS).send(again).expect(409);
      expect(body).toMatchObject({ code: 'possible-duplicate', patientIds: [w.byron.id] });
      expect(JSON.stringify(body)).not.toMatch(/byron/i);
      expect(await t.prisma.patient.count()).toBe(4);
      // The answer named a patient, so it is recorded like a search result.
      expect(await audits('patient:search')).toMatchObject([{ resourceIds: [w.byron.id] }]);

      // The same person in another clinic group is nobody's duplicate here.
      const foreign = {
        ...again,
        givenName: w.foreign.givenName,
        familyName: w.foreign.familyName,
      };
      await t.http().post(PATIENTS).send(foreign).expect(201);

      const confirmed = await t
        .http()
        .post(PATIENTS)
        .send({ ...again, confirmNew: true });
      expect(confirmed.status).toBe(201);
      expect(confirmed.body.id).not.toBe(w.byron.id);
    });

    it('lets only one of two simultaneous registrations of one person through', async () => {
      caller = w.staff('front_desk');
      const answers = await Promise.all([
        t.http().post(PATIENTS).send(newPatient()),
        t
          .http()
          .post(PATIENTS)
          .send({ ...newPatient(), familyName: 'HOPPER' }),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
      expect(await t.prisma.patient.count({ where: { givenName: 'Grace' } })).toBe(1);
    });

    it('names the wrong fields without repeating them', async () => {
      caller = w.staff('front_desk');
      const response = await t
        .http()
        .post(PATIENTS)
        .send({
          ...newPatient(),
          dateOfBirth: '2999-01-01',
          sex: 'secret-value',
          language: 'English',
        })
        .expect(400);
      const paths = response.body.fields.map((field: { path: string }) => field.path);
      expect(paths.sort()).toEqual(['dateOfBirth', 'language', 'sex']);
      expect(response.text).not.toContain('2999');
    });
  });

  describe('opening a record', () => {
    const identity = () => ({
      recordNumber: w.lovelace.recordNumber,
      givenName: 'Ada',
      familyName: 'Lovelace',
      preferredName: 'Countess',
      dateOfBirth: '1985-12-10',
    });
    const demographics = { sex: 'female', language: 'en' };
    const groups = () => ({
      identity: identity(),
      contact: { phone: null, email: null, address: null, emergency: null },
      demographics,
      insurance: { policies: [] },
    });
    type Group = keyof ReturnType<typeof groups>;

    // Allergies have no table yet. They are still withheld by name from the roles that may
    // not read them.
    it.each<[StaffRole, Group[], string[]]>([
      ['physician', ['identity', 'contact', 'demographics'], ['insurance']],
      ['nurse', ['identity', 'contact', 'demographics'], ['insurance']],
      ['front_desk', ['identity', 'contact', 'demographics', 'insurance'], ['allergies']],
      ['billing', ['identity', 'contact', 'insurance'], ['demographics', 'allergies']],
      ['clinic_admin', ['identity', 'contact'], ['demographics', 'insurance', 'allergies']],
    ])(
      'shows %s the field groups of their role and names the rest',
      async (role, shown, withheld) => {
        caller = w.staff(role);
        const { body } = await t.http().get(`${PATIENTS}/${w.lovelace.id}`).expect(200);
        expect(body).toEqual({
          id: w.lovelace.id,
          status: 'active',
          version: 1,
          restricted: false,
          clinics: [{ id: w.north.id, name: 'North' }],
          ...Object.fromEntries(shown.map((group) => [group, groups()[group]])),
          withheld,
        });
        expect(await t.prisma.auditEvent.findMany()).toMatchObject([
          {
            action: 'patient:read',
            resourceType: 'patient',
            resourceId: w.lovelace.id,
            patientId: w.lovelace.id,
            clinicId: w.north.id,
            actorRoles: [role],
            fieldGroups: shown,
            outcome: 'allowed',
            requestId: `request-by-${role}`,
          },
        ]);
      },
    );

    it('shows patients their own record, and nobody else’s', async () => {
      caller = w.portal(w.lovelace);
      const { body } = await t.http().get(`${PATIENTS}/${w.lovelace.id}`).expect(200);
      expect(body).toMatchObject({ identity: identity(), demographics, withheld: ['allergies'] });
      await t.http().get(`${PATIENTS}/${w.byron.id}`).expect(403);
      expect(await audits('patient:read')).toMatchObject([
        { actorKind: 'patient', patientId: w.lovelace.id, clinicId: null, outcome: 'allowed' },
        { actorKind: 'patient', patientId: w.byron.id, fieldGroups: [], outcome: 'denied' },
      ]);
    });

    it('refuses staff of another clinic, with nothing of the record in the answer', async () => {
      caller = w.staff('physician', w.south);
      const response = await t.http().get(`${PATIENTS}/${w.lovelace.id}`).expect(403);
      expect(response.text).not.toMatch(/Lovelace|1985/);
      expect(await t.prisma.auditEvent.findMany()).toMatchObject([
        {
          action: 'patient:read',
          patientId: w.lovelace.id,
          resourceId: w.lovelace.id,
          actorRoles: ['physician'],
          outcome: 'denied',
        },
      ]);
      // Registered at both clinics, so reachable through the caller's own.
      await t.http().get(`${PATIENTS}/${w.both.id}`).expect(200);
      expect(await audits('patient:read')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ patientId: w.both.id, clinicId: w.south.id }),
        ]),
      );
    });

    it('says not found for another clinic group, like for no patient at all', async () => {
      caller = w.staff('physician');
      const foreign = await t.http().get(`${PATIENTS}/${w.foreign.id}`).expect(404);
      const missing = await t.http().get(`${PATIENTS}/${w.group.id}`).expect(404);
      expect(foreign.body.code).toBe('patient-not-found');
      expect(missing.body).toEqual({ ...foreign.body, requestId: missing.body.requestId });
      // Both attempts are on record in the caller's group, as IDs that were asked for.
      const attempt = { clinicGroupId: w.group.id, patientId: null, outcome: 'denied' };
      expect(await t.prisma.auditEvent.findMany({ orderBy: { id: 'asc' } })).toMatchObject([
        { ...attempt, resourceId: w.foreign.id },
        { ...attempt, resourceId: w.group.id },
      ]);
    });
  });

  describe('editing', () => {
    const patch = (group: string, body: object, patient = w.lovelace) =>
      t.http().patch(`${PATIENTS}/${patient.id}/${group}`).send(body);

    it('changes the identity, keeps the old values and audits the change', async () => {
      caller = w.staff('front_desk');
      const { body } = await patch('identity', {
        version: 1,
        familyName: 'King',
        preferredName: null,
        dateOfBirth: '1985-12-10',
      }).expect(200);
      expect(body).toMatchObject({
        version: 2,
        identity: { givenName: 'Ada', familyName: 'King', preferredName: null },
        withheld: ['allergies'],
      });
      // The date of birth was sent and did not change, so the history leaves it out.
      expect(await t.prisma.patientRecordVersion.findMany()).toMatchObject([
        {
          patientId: w.lovelace.id,
          entityType: 'patient',
          entityId: w.lovelace.id,
          fieldGroup: 'identity',
          before: { familyName: 'Lovelace', preferredName: 'Countess' },
          after: { familyName: 'King', preferredName: null },
          changedBy: accountOf(caller),
        },
      ]);
      const [change] = await audits('patient:update');
      expect(change).toMatchObject({
        patientId: w.lovelace.id,
        clinicId: w.north.id,
        fieldGroups: ['identity'],
        outcome: 'allowed',
      });
      // Names of field groups only, never what was written.
      expect(JSON.stringify(change)).not.toMatch(/King|Lovelace/);
      expect(await audits('patient:read')).toHaveLength(1);
    });

    it('lets a nurse change demographics and not the identity', async () => {
      caller = w.staff('nurse');
      const { body } = await patch('demographics', { version: 1, language: 'es-MX' }).expect(200);
      expect(body).toMatchObject({
        version: 2,
        demographics: { sex: 'female', language: 'es-MX' },
      });
      await patch('identity', { version: 2, givenName: 'Augusta' }).expect(403);
      caller = w.staff('physician');
      await patch('demographics', { version: 2, sex: 'unknown' }).expect(403);
      caller = w.staff('billing');
      await patch('demographics', { version: 2, sex: 'unknown' }).expect(403);

      const stored = await t.prisma.patient.findUniqueOrThrow({ where: { id: w.lovelace.id } });
      expect(stored).toMatchObject({
        givenName: 'Ada',
        sex: 'female',
        language: 'es-MX',
        version: 2,
      });
      expect(await audits('patient:update')).toMatchObject([{ outcome: 'denied' }]);
      expect(await audits('patient.demographics:update')).toHaveLength(3);
    });

    it('refuses the front desk of another clinic, and records it with the patient', async () => {
      caller = w.staff('front_desk', w.south);
      await patch('identity', { version: 1, familyName: 'Taken' }).expect(403);
      await patch('demographics', { version: 1, sex: 'male' }).expect(403);
      await patch('identity', { version: 1, familyName: 'Taken' }, w.foreign).expect(404);
      expect(await t.prisma.patient.count({ where: { version: { gt: 1 } } })).toBe(0);
      expect(await t.prisma.patientRecordVersion.count()).toBe(0);
      expect(await t.prisma.auditEvent.findMany({ orderBy: { id: 'asc' } })).toMatchObject([
        { action: 'patient:update', patientId: w.lovelace.id, outcome: 'denied' },
        { action: 'patient.demographics:update', patientId: w.lovelace.id, outcome: 'denied' },
        { action: 'patient:update', patientId: null, resourceId: w.foreign.id, outcome: 'denied' },
      ]);
    });

    it('records every refusal when more arrive at once than there are connections', async () => {
      caller = w.staff('front_desk', w.south);
      const attempts = Array.from({ length: 30 }, () =>
        patch('identity', { version: 1, familyName: 'Taken' }),
      );
      const answers = await Promise.all(attempts);
      expect(answers.map((answer) => answer.status)).toEqual(Array(30).fill(403));
      expect(await t.prisma.auditEvent.count({ where: { outcome: 'denied' } })).toBe(30);
    });

    it('refuses an outdated version, and lets one of two simultaneous edits through', async () => {
      caller = w.staff('front_desk');
      const stale = await patch('identity', { version: 7, familyName: 'King' }).expect(409);
      expect(stale.body.code).toBe('outdated-version');
      const answers = await Promise.all([
        patch('identity', { version: 1, familyName: 'King' }),
        patch('demographics', { version: 1, language: 'fr' }),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      const stored = await t.prisma.patient.findUniqueOrThrow({ where: { id: w.lovelace.id } });
      expect(stored.version).toBe(2);
      expect(await t.prisma.patientRecordVersion.count()).toBe(1);
    });

    it('does nothing when nothing would change, and needs at least one field', async () => {
      caller = w.staff('front_desk');
      const { body } = await patch('identity', { version: 1, givenName: 'Ada' }).expect(200);
      expect(body.version).toBe(1);
      expect(await t.prisma.patientRecordVersion.count()).toBe(0);
      expect(await audits('patient:update')).toHaveLength(0);
      await patch('identity', { version: 1 }).expect(400);
      await patch('demographics', { version: 1, givenName: 'Augusta' }).expect(400);
    });

    it('refuses to edit an inactive patient', async () => {
      await t.prisma.patient.update({ where: { id: w.lovelace.id }, data: { status: 'inactive' } });
      caller = w.staff('front_desk');
      const response = await patch('identity', { version: 1, givenName: 'Augusta' }).expect(422);
      expect(response.body.code).toBe('patient-inactive');
    });

    it('keeps old values in rows that the application cannot rewrite', async () => {
      caller = w.staff('front_desk');
      await patch('identity', { version: 1, familyName: 'King' }).expect(200);
      const db = t.app.get(Database).for({ clinicGroupId: w.group.id });
      await expect(db.patientRecordVersion.updateMany({ data: { after: {} } })).rejects.toThrow(
        /permission denied/,
      );
      await expect(db.patientRecordVersion.deleteMany()).rejects.toThrow(/permission denied/);
    });
  });

  describe('history', () => {
    const history = (query = '') => t.http().get(`${PATIENTS}/${w.lovelace.id}/history${query}`);
    const edit = async () => {
      caller = w.staff('front_desk');
      const path = `${PATIENTS}/${w.lovelace.id}`;
      await t.http().patch(`${path}/identity`).send({ version: 1, familyName: 'King' }).expect(200);
      await t.http().patch(`${path}/demographics`).send({ version: 2, sex: 'other' }).expect(200);
      await t
        .http()
        .patch(`${path}/identity`)
        .send({ version: 3, givenName: 'Augusta' })
        .expect(200);
    };

    it('lists changes newest first, with who made them', async () => {
      await edit();
      const { body } = await history().expect(200);
      expect(body).toEqual({
        nextCursor: null,
        withheld: ['allergies'],
        items: [
          {
            id: expect.any(String),
            fieldGroup: 'identity',
            entityType: 'patient',
            entityId: w.lovelace.id,
            changedAt: expect.any(String),
            changedBy: accountOf(caller),
            // The people of this world have no staff record. Names are in history-names.spec.ts.
            author: { kind: 'unknown' },
            before: { givenName: 'Ada' },
            after: { givenName: 'Augusta' },
          },
          expect.objectContaining({
            fieldGroup: 'demographics',
            before: { sex: 'female' },
            after: { sex: 'other' },
          }),
          expect.objectContaining({
            fieldGroup: 'identity',
            before: { familyName: 'Lovelace' },
            after: { familyName: 'King' },
          }),
        ],
      });
      expect(await audits('patient.history:read')).toMatchObject([
        {
          resourceType: 'patient-record-version',
          resourceIds: body.items.map((item: { id: string }) => item.id),
          patientId: w.lovelace.id,
          clinicId: w.north.id,
          fieldGroups: ['identity', 'demographics'],
          outcome: 'allowed',
        },
      ]);
    });

    it('leaves out the field groups the reader may not see, on every page', async () => {
      await edit();
      caller = w.staff('billing');
      const first = await history('?limit=1').expect(200);
      expect(first.body.withheld).toEqual(['demographics', 'allergies']);
      expect(first.body.items).toMatchObject([{ after: { givenName: 'Augusta' } }]);
      const second = await history(`?limit=1&cursor=${first.body.nextCursor}`).expect(200);
      expect(second.body).toMatchObject({
        items: [{ fieldGroup: 'identity', after: { familyName: 'King' } }],
        nextCursor: null,
      });
      expect(JSON.stringify([first.body, second.body])).not.toMatch(/other|female/);
      expect(await audits('patient.history:read')).toMatchObject([
        { fieldGroups: ['identity'] },
        { fieldGroups: ['identity'] },
      ]);
    });

    it('is closed to patients, to other clinics and to other groups', async () => {
      caller = w.portal(w.lovelace);
      await history().expect(403);
      caller = w.staff('clinic_admin', w.south);
      await history().expect(403);
      await t.http().get(`${PATIENTS}/${w.foreign.id}/history`).expect(404);
      expect(await audits('patient.history:read')).toMatchObject([
        { outcome: 'denied', resourceType: 'route' },
        { outcome: 'denied', patientId: w.lovelace.id },
        { outcome: 'denied', patientId: null, resourceId: w.foreign.id },
      ]);
    });
  });
});
