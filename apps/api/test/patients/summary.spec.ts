import type { Role } from '@wardline/permissions';
import { startApp, type TenantContext, type TestApp } from '../app';
import { makeWorld, type World } from './world';

const PATIENTS = '/api/v1/patients';

describe('the referral summary', () => {
  let t: TestApp;
  let w: World;
  let caller: TenantContext | null = null;
  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  let insurance: object;
  beforeEach(async () => {
    await t.reset();
    w = await makeWorld(t);
    caller = null;
    const patient = { clinicGroupId: w.group.id, patientId: w.lovelace.id };
    await t.prisma.allergy.createMany({
      data: [
        { ...patient, substance: 'Latex', reaction: 'Hives', severity: 'severe' },
        {
          ...patient,
          substance: 'Pollen',
          severity: 'mild',
          status: 'void',
          voidedAt: new Date('2026-11-02T15:00:00Z'),
          voidReason: 'Outgrown',
        },
      ],
    });
    await t.prisma.patientContact.create({
      data: { ...patient, kind: 'phone', phone: '555-0100' },
    });
    const payer = await t.make.payer(w.group, { name: 'Northstar Mutual' });
    const policy = await t.make.policy(w.lovelace, payer, { memberNumber: 'M-1001' });
    insurance = {
      policies: [
        {
          id: policy.id,
          payer: { id: payer.id, code: payer.code, name: 'Northstar Mutual' },
          memberNumber: 'M-1001',
          groupNumber: null,
          priority: 'primary',
          validFrom: '2026-01-01',
          validTo: null,
        },
      ],
    };
  });

  const summary = (patient: { id: string } = w.lovelace) =>
    t.http().get(`${PATIENTS}/${patient.id}/summary`);
  const groups = () => ({
    identity: {
      recordNumber: w.lovelace.recordNumber,
      givenName: 'Ada',
      familyName: 'Lovelace',
      preferredName: 'Countess',
      dateOfBirth: '1985-12-10',
    },
    contact: { phone: { phone: '555-0100' }, email: null, address: null, emergency: null },
    insurance,
    allergies: [
      expect.objectContaining({
        substance: 'Latex',
        reaction: 'Hives',
        severity: 'severe',
        status: 'active',
      }),
    ],
  });
  type Group = keyof ReturnType<typeof groups>;

  it.each<[Role, Group[], Group[]]>([
    ['physician', ['identity', 'contact', 'allergies'], ['insurance']],
    ['nurse', ['identity', 'contact', 'allergies'], ['insurance']],
    ['front_desk', ['identity', 'contact', 'insurance'], ['allergies']],
    ['billing', ['identity', 'contact', 'insurance'], ['allergies']],
    ['clinic_admin', ['identity', 'contact'], ['insurance', 'allergies']],
    ['patient', ['identity', 'contact', 'insurance'], ['allergies']],
  ])('shows %s the field groups of the role and names the rest', async (role, shown, withheld) => {
    caller = w.as(role);
    const before = Date.now();
    const { body, text } = await summary().expect(200);
    expect(body).toEqual({
      patientId: w.lovelace.id,
      generatedAt: expect.any(String),
      clinics: [{ id: w.north.id, name: 'North' }],
      ...Object.fromEntries(shown.map((group) => [group, groups()[group]])),
      withheld,
    });
    expect(Date.parse(body.generatedAt)).toBeGreaterThanOrEqual(before);
    // Voided allergies and demographics are not part of a summary, for anyone.
    expect(text).not.toMatch(/Pollen|Outgrown|female/);
    if (withheld.includes('allergies')) expect(text).not.toMatch(/Latex|Hives/);
    if (withheld.includes('insurance')) expect(text).not.toMatch(/Northstar|M-1001/);
  });

  it('refuses system admins at the route', async () => {
    caller = w.as('system_admin');
    const response = await summary().expect(403);
    expect(response.text).not.toMatch(/Lovelace|Latex/);
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([
      { action: 'patient:read', resourceType: 'route', outcome: 'denied' },
    ]);
  });

  it('refuses another clinic and another patient’s portal account, and records it', async () => {
    caller = w.staff('physician', w.south);
    const response = await summary().expect(403);
    expect(response.text).not.toMatch(/Lovelace|1985|Latex/);
    caller = w.portal(w.byron);
    await summary().expect(403);
    const refused = { action: 'patient:read', patientId: w.lovelace.id, outcome: 'denied' };
    expect(await t.prisma.auditEvent.findMany({ orderBy: { id: 'asc' } })).toMatchObject([
      { ...refused, actorRoles: ['physician'] },
      { ...refused, actorKind: 'patient' },
    ]);
    // Registered at both clinics, so reachable through the caller's own.
    caller = w.staff('physician', w.south);
    const reachable = await summary(w.both).expect(200);
    expect(reachable.body.clinics.map((clinic: { name: string }) => clinic.name)).toEqual([
      'North',
      'South',
    ]);
    expect(reachable.body).toMatchObject({ allergies: [], withheld: ['insurance'] });
  });

  it('says not found for another clinic group, like for no patient at all', async () => {
    caller = w.staff('physician');
    const foreign = await summary(w.foreign).expect(404);
    const missing = await summary(w.group).expect(404);
    expect(foreign.body.code).toBe('patient-not-found');
    expect(missing.body).toEqual({ ...foreign.body, requestId: missing.body.requestId });
    expect(foreign.text).not.toMatch(/Babbage/);
  });
});
