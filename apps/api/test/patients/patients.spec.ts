import type { StaffRole } from '@wardline/db';
import { startApp, type TenantContext, type TestApp } from '../app';
import { makeWorld, type World } from './world';

const PATIENTS = '/api/v1/patients';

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

  describe('opening a record', () => {
    const identity = () => ({
      recordNumber: w.lovelace.recordNumber,
      givenName: 'Ada',
      familyName: 'Lovelace',
      preferredName: 'Countess',
      dateOfBirth: '1985-12-10',
    });
    const demographics = { sex: 'female', language: 'en' };

    // Contact, insurance and allergies have nothing recorded yet. They are still withheld by
    // name from the roles that may not read them.
    it.each<[StaffRole, object | undefined, string[]]>([
      ['physician', demographics, ['insurance']],
      ['nurse', demographics, ['insurance']],
      ['front_desk', demographics, ['allergies']],
      ['billing', undefined, ['demographics', 'allergies']],
      ['clinic_admin', undefined, ['demographics', 'insurance', 'allergies']],
    ])(
      'shows %s the field groups of their role and names the rest',
      async (role, shown, withheld) => {
        caller = w.staff(role);
        const { body } = await t.http().get(`${PATIENTS}/${w.lovelace.id}`).expect(200);
        expect(body).toEqual({
          id: w.lovelace.id,
          status: 'active',
          version: 1,
          clinics: [{ id: w.north.id, name: 'North' }],
          identity: identity(),
          ...(shown && { demographics: shown }),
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
            fieldGroups: shown ? ['identity', 'demographics'] : ['identity'],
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
      expect(missing.body.code).toBe(foreign.body.code);
      expect(await t.prisma.auditEvent.count()).toBe(0);
    });
  });
});
