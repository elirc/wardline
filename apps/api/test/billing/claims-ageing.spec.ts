import type { ClaimStatus } from '@wardline/db';
import { addDays, toInstant } from '@wardline/time';
import { ClaimsAgeingService } from '../../src/modules/billing/claims-ageing.service';
import { startApp, type TenantContext, type TestApp } from '../app';
import { asStaff, clinicGroup, type World } from '../scheduling/world';

const REPORT = '/api/v1/reports/claims-ageing';
const CHICAGO = 'America/Chicago';
const DENVER = 'America/Denver';
// Noon on Friday 11 December 2026 at the north clinic, which is in Chicago.
const TODAY = '2026-12-11';
const NOW = toInstant(TODAY, '12:00', CHICAGO)!;

type Made = TestApp['make'];
type Payer = Awaited<ReturnType<Made['payer']>>;
type Clinic = World['north'];

interface ClaimData {
  status?: ClaimStatus;
  /** How many days ago it was sent, on the clinic's calendar, and at what time there. */
  daysAgo?: number;
  time?: string;
  cents?: number;
  payer?: Payer;
  clinic?: Clinic;
  replaces?: { id: string; visitId: string };
}

describe('claims ageing', () => {
  let t: TestApp;
  let w: World;
  let northstar: Payer;
  let harbour: Payer;
  let caller: TenantContext | null = null;
  const policies = new Map<string, { id: string; patient: Awaited<ReturnType<Made['patient']>> }>();
  const types = new Map<string, Awaited<ReturnType<Made['appointmentType']>>>();

  /** A patient of the group who is insured with this payer. */
  const insuredWith = async (group: World['group'], payer: Payer) => {
    let cover = policies.get(payer.id);
    if (!cover) {
      const patient = await t.make.patient(group);
      cover = { id: (await t.make.policy(patient, payer)).id, patient };
      policies.set(payer.id, cover);
    }
    return cover;
  };

  /**
   * A claim, written straight to the table with a visit of its own. It was submitted today
   * unless the test says when, and bills 100.00 to Northstar from the north clinic.
   */
  const claim = async (data: ClaimData = {}, world = w) => {
    const { status = 'submitted', daysAgo = 0, time = '09:00', cents = 10_000 } = data;
    const clinic = data.clinic ?? world.north;
    const payer = data.payer ?? northstar;
    const cover = await insuredWith(world.group, payer);
    let visitId = data.replaces?.visitId;
    if (!visitId) {
      const type = types.get(world.group.id) ?? (await t.make.appointmentType(world.group));
      types.set(world.group.id, type);
      const appointment = await t.make.appointment(
        { patient: cover.patient, clinic, provider: world.provider, type },
        { status: 'completed' },
      );
      visitId = (await t.make.visit(appointment, { status: 'completed' })).id;
    }
    const zone = clinic.timeZone;
    return t.prisma.claim.create({
      data: {
        clinicGroupId: world.group.id,
        visitId,
        patientId: cover.patient.id,
        clinicId: clinic.id,
        serviceDate: new Date(TODAY),
        policyId: cover.id,
        payerCode: payer.code,
        payerName: payer.name,
        memberNumber: 'M-1',
        status,
        billedCents: cents,
        // The database wants a moment of submission on every claim but a draft.
        submittedAt: status === 'draft' ? null : toInstant(addDays(TODAY, -daysAgo), time, zone),
        replacesClaimId: data.replaces?.id ?? null,
      },
    });
  };
  const read = (ctx: TenantContext, query: Record<string, string> = {}) => {
    caller = ctx;
    return t.http().get(`${REPORT}?${new URLSearchParams(query)}`);
  };
  /** The report at NOW, through the service, which is the only way to choose the moment. */
  const reportAt = (ctx: TenantContext, clinic?: Clinic, now = NOW) =>
    t.app.get(ClaimsAgeingService).read(ctx, { clinicId: clinic?.id }, now);
  const amounts = (
    days0to30Cents: number,
    days31to60Cents: number,
    days61to90Cents: number,
    over90DaysCents: number,
    claims: number,
  ) => ({
    days0to30Cents,
    days31to60Cents,
    days61to90Cents,
    over90DaysCents,
    totalCents: days0to30Cents + days31to60Cents + days61to90Cents + over90DaysCents,
    claims,
  });

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    policies.clear();
    types.clear();
    w = await clinicGroup(t.make);
    northstar = await t.make.payer(w.group, { code: 'NORTHSTAR', name: 'Northstar Mutual' });
    harbour = await t.make.payer(w.group, { code: 'HARBOUR', name: 'Harbour Health' });
  });

  describe('the buckets', () => {
    it('add up what was billed by payer and by days since submission, in whole cents', async () => {
      await claim({ daysAgo: 0, cents: 12_345 });
      await claim({ daysAgo: 30, cents: 1 });
      await claim({ daysAgo: 31, cents: 200 });
      await claim({ daysAgo: 60, cents: 3_000 });
      await claim({ daysAgo: 61, cents: 40_000 });
      await claim({ daysAgo: 90, cents: 500_000 });
      await claim({ daysAgo: 91, cents: 6_000_000 });
      await claim({ daysAgo: 400, cents: 70_000_000 });
      await claim({ daysAgo: 45, cents: 999, payer: harbour });

      const report = await reportAt(w.as.billing, w.north);

      expect(report).toEqual({
        asOf: NOW.toISOString(),
        items: [
          {
            clinicId: w.north.id,
            payerCode: 'HARBOUR',
            payerName: 'Harbour Health',
            ...amounts(0, 999, 0, 0, 1),
          },
          {
            clinicId: w.north.id,
            payerCode: 'NORTHSTAR',
            payerName: 'Northstar Mutual',
            ...amounts(12_346, 3_200, 540_000, 76_000_000, 8),
          },
        ],
        totals: amounts(12_346, 4_199, 540_000, 76_000_000, 9),
      });
    });

    it('count days on the clinic’s calendar, whatever the hour the claim was sent at', async () => {
      // Sent just after midnight 30 days ago, which is more than 30 times 24 hours before noon.
      await claim({ daysAgo: 30, time: '00:05', cents: 100 });
      // Sent just before midnight 31 days ago.
      await claim({ daysAgo: 31, time: '23:55', cents: 20 });

      expect((await reportAt(w.as.billing, w.north)).totals).toEqual(amounts(100, 20, 0, 0, 2));
      // After midnight in Chicago both are a day older.
      const tomorrow = toInstant(addDays(TODAY, 1), '00:01', CHICAGO)!;
      expect((await reportAt(w.as.billing, w.north, tomorrow)).totals).toEqual(
        amounts(0, 120, 0, 0, 2),
      );
    });

    it('use each clinic’s own zone', async () => {
      const admin = await t.make.staff(w.group, [
        { clinic: w.north, role: 'clinic_admin' },
        { clinic: w.south, role: 'clinic_admin' },
      ]);
      const ctx = asStaff(
        admin,
        { clinic: w.north, role: 'clinic_admin' },
        { clinic: w.south, role: 'clinic_admin' },
      );
      await claim({ daysAgo: 30, cents: 100 });
      await claim({ daysAgo: 30, cents: 100, clinic: w.south });
      // 00:30 on the 12th in Chicago is still 23:30 on the 11th in Denver.
      const late = toInstant(addDays(TODAY, 1), '00:30', CHICAGO)!;
      expect(w.south.timeZone).toBe(DENVER);

      const { items } = await reportAt(ctx, undefined, late);

      const byClinic = new Map(items.map((item) => [item.clinicId, item]));
      expect(byClinic.get(w.north.id)).toMatchObject(amounts(0, 100, 0, 0, 1));
      expect(byClinic.get(w.south.id)).toMatchObject(amounts(100, 0, 0, 0, 1));
    });

    it('name the payer as the claim that was sent last does', async () => {
      await claim({ daysAgo: 50 });
      await t.prisma.claim.updateMany({ data: { payerName: 'Northstar Mutual Ltd' } });
      await claim({ daysAgo: 70 });

      const { items } = await reportAt(w.as.billing, w.north);

      expect(items).toMatchObject([{ payerName: 'Northstar Mutual Ltd', claims: 2 }]);
    });
  });

  describe('which claims are open', () => {
    it('are those that were submitted or accepted, and not drafts, paid or denied ones', async () => {
      await claim({ status: 'submitted', cents: 1 });
      await claim({ status: 'accepted', cents: 20 });
      await claim({ status: 'draft', cents: 300 });
      await claim({ status: 'paid', cents: 4_000 });
      await claim({ status: 'denied', cents: 50_000 });

      expect((await reportAt(w.as.billing, w.north)).totals).toEqual(amounts(21, 0, 0, 0, 2));
    });

    it('keep a rejected claim until its correction is sent, so the money is counted once', async () => {
      const rejected = await claim({ status: 'rejected', daysAgo: 40, cents: 700 });
      const report = () => reportAt(w.as.billing, w.north);
      expect((await report()).totals).toEqual(amounts(0, 700, 0, 0, 1));

      const correction = await claim({ status: 'draft', cents: 650, replaces: rejected });
      expect((await report()).totals).toEqual(amounts(0, 700, 0, 0, 1));

      await t.prisma.claim.update({
        where: { id: correction.id },
        data: { status: 'submitted', submittedAt: toInstant(addDays(TODAY, -2), '10:00', CHICAGO) },
      });
      // The correction counts from its own submission.
      expect((await report()).totals).toEqual(amounts(650, 0, 0, 0, 1));
    });

    it('answers with nothing when no claim is open', async () => {
      await claim({ status: 'paid' });

      expect(await reportAt(w.as.billing, w.north)).toEqual({
        asOf: NOW.toISOString(),
        items: [],
        totals: amounts(0, 0, 0, 0, 0),
      });
    });
  });

  describe('who reads it', () => {
    it('is billing staff and admins, for their own clinics and no others', async () => {
      await claim({ cents: 100 });
      await claim({ cents: 20, clinic: w.south });
      const theirs = await clinicGroup(t.make);
      const theirPayer = await t.make.payer(theirs.group, { code: 'NORTHSTAR', name: 'Other' });
      await claim({ cents: 3, payer: theirPayer }, theirs);

      for (const ctx of [w.as.billing, w.as.clinic_admin]) {
        const all = await read(ctx).expect(200);
        expect(all.body.totals.totalCents).toBe(100);
        const one = await read(ctx, { clinicId: w.north.id }).expect(200);
        expect(one.body.items).toMatchObject([{ clinicId: w.north.id, totalCents: 100 }]);
      }
      const other = await read(theirs.as.billing).expect(200);
      expect(other.body.items).toMatchObject([{ clinicId: theirs.north.id, totalCents: 3 }]);
      // Reading a report leaves no audit entry.
      expect(await t.prisma.auditEvent.count()).toBe(0);
    });

    it('refuses another clinic, another group’s clinic and every other role, and records it', async () => {
      await claim();
      const theirs = await clinicGroup(t.make);
      const atTheClinic = [
        await read(w.as.billing, { clinicId: w.south.id }),
        await read(theirs.as.billing, { clinicId: w.north.id }),
      ];
      const roles = [w.as.physician, w.as.nurse, w.as.front_desk, w.as.system_admin, w.as.patient];
      const atTheDoor = [];
      for (const ctx of roles) atTheDoor.push(await read(ctx, { clinicId: w.north.id }));

      for (const response of [...atTheClinic, ...atTheDoor]) {
        expect(response.status).toBe(403);
        expect(response.body.items).toBeUndefined();
      }
      const entries = await t.prisma.auditEvent.findMany();
      expect(entries).toHaveLength(7);
      expect(
        entries.every(
          (entry) => entry.outcome === 'denied' && entry.action === 'report.claims-ageing:read',
        ),
      ).toBe(true);
      expect(entries.filter((entry) => entry.resourceType === 'report')).toHaveLength(2);
    });

    it('shows totals and nothing of a claim, a visit or a patient', async () => {
      await claim();

      const { body } = await read(w.as.billing).expect(200);

      expect(Object.keys(body).sort()).toEqual(['asOf', 'items', 'totals']);
      expect(Object.keys(body.items[0]).sort()).toEqual([
        'claims',
        'clinicId',
        'days0to30Cents',
        'days31to60Cents',
        'days61to90Cents',
        'over90DaysCents',
        'payerCode',
        'payerName',
        'totalCents',
      ]);
    });

    it('asks for a clinic by its ID', async () => {
      await read(w.as.billing, { clinicId: 'north' }).expect(400);
    });
  });
});
