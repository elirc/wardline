import { startApp, type TenantContext, type TestApp } from '../app';
import { billingWorld, CHARGES, CLAIMS, type BillingWorld } from './world';

describe('charges', () => {
  let t: TestApp;
  let w: BillingWorld;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  const patch = (ctx: TenantContext, id: string, body: object) =>
    as(ctx).patch(`${CHARGES}/${id}`).send(body);
  const voidIt = (ctx: TenantContext, id: string, body: object = { reason: 'Entered twice' }) =>
    as(ctx).post(`${CHARGES}/${id}/void`).send(body);
  const claimOf = (visitId: string) =>
    t.prisma.claim.findFirstOrThrow({
      where: { visitId },
      include: { lines: { orderBy: { code: 'asc' } } },
    });
  const audits = (action: string) =>
    t.prisma.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } });
  /** What a change to a charge writes to, to show that a request changed nothing. */
  const contents = async () => ({
    charges: await t.prisma.charge.findMany({ orderBy: { id: 'asc' } }),
    claims: await t.prisma.claim.findMany({ orderBy: { id: 'asc' } }),
    lines: await t.prisma.claimLine.findMany({ orderBy: { id: 'asc' } }),
  });

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await billingWorld(t);
  });

  describe('changing', () => {
    it('changes the quantity, and the draft claim follows', async () => {
      const { visit, charges } = await w.billedVisit();
      const [, vaccine] = charges;

      const { body } = await patch(w.as.billing, vaccine!.id, { version: 1, quantity: 3 }).expect(
        200,
      );

      expect(body).toEqual({
        id: vaccine!.id,
        visitId: visit.id,
        patientId: w.patient.id,
        clinicId: w.north.id,
        code: 'VAC.FLU',
        description: 'Influenza vaccine, one dose',
        quantity: 3,
        unitPriceCents: 3_500,
        amountCents: 10_500,
        status: 'billable',
        voidedReason: null,
        voidedAt: null,
        version: 2,
      });
      const claim = await claimOf(visit.id);
      expect(claim).toMatchObject({ status: 'draft', billedCents: 23_000, version: 2 });
      expect(claim.lines.map((line) => [line.code, line.quantity, line.amountCents])).toEqual([
        ['OV-20', 1, 12_500],
        ['VAC.FLU', 3, 10_500],
      ]);
      expect(await audits('charge:update')).toMatchObject([
        {
          actorAccountId: w.staff.billing.account.id,
          resourceType: 'charge',
          resourceId: vaccine!.id,
          patientId: w.patient.id,
          clinicId: w.north.id,
          outcome: 'allowed',
        },
      ]);
    });

    it('changes the price of this charge alone, and leaves the price list as it is', async () => {
      const { visit, charges } = await w.billedVisit();

      const { body } = await patch(w.as.billing, charges[0]!.id, {
        version: 1,
        unitPriceCents: 10_000,
        quantity: 2,
      }).expect(200);

      expect(body).toMatchObject({ quantity: 2, unitPriceCents: 10_000, amountCents: 20_000 });
      expect(await claimOf(visit.id)).toMatchObject({ billedCents: 27_000 });
      const listed = await t.prisma.serviceCode.findFirstOrThrow({ where: { code: 'OV-20' } });
      expect(listed.unitPriceCents).toBe(12_500);
    });

    it('makes an unpriced charge billable once it has a price', async () => {
      const { visit, charges } = await w.billedVisit([{ code: 'XRAY-9', quantity: 2 }]);
      expect(charges).toMatchObject([{ status: 'unpriced', amountCents: 0 }]);

      const more = await patch(w.as.billing, charges[0]!.id, { version: 1, quantity: 3 });
      expect(more.body).toMatchObject({ status: 'unpriced', quantity: 3, amountCents: 0 });
      const { body } = await patch(w.as.billing, charges[0]!.id, {
        version: 2,
        unitPriceCents: 4_000,
      }).expect(200);

      expect(body).toMatchObject({
        status: 'billable',
        description: null,
        unitPriceCents: 4_000,
        amountCents: 12_000,
      });
      expect(await claimOf(visit.id)).toMatchObject({ billedCents: 12_000 });
    });

    it('works for a visit without a claim', async () => {
      await t.prisma.insurancePolicy.deleteMany();
      const { charges, claim } = await w.billedVisit();
      expect(claim).toBeNull();

      const { body } = await patch(w.as.billing, charges[0]!.id, { version: 1, quantity: 2 });

      expect(body).toMatchObject({ quantity: 2, amountCents: 25_000 });
      expect(await t.prisma.claim.count()).toBe(0);
    });

    it('refuses an outdated version, and changes nothing', async () => {
      const { charges } = await w.billedVisit();
      await patch(w.as.billing, charges[0]!.id, { version: 1, quantity: 2 }).expect(200);
      const before = await contents();

      const { body } = await patch(w.as.billing, charges[0]!.id, {
        version: 1,
        quantity: 5,
      }).expect(409);

      expect(body.code).toBe('outdated-version');
      expect(await contents()).toEqual(before);
    });

    it('refuses a body without a change, a quantity of none, and a price that is not whole cents', async () => {
      const { charges } = await w.billedVisit();
      const id = charges[0]!.id;

      await patch(w.as.billing, id, { version: 1 }).expect(400);
      await patch(w.as.billing, id, { version: 1, quantity: 0 }).expect(400);
      await patch(w.as.billing, id, { version: 1, quantity: 1_000 }).expect(400);
      await patch(w.as.billing, id, { version: 1, unitPriceCents: 12.5 }).expect(400);
      await patch(w.as.billing, id, { version: 1, unitPriceCents: -1 }).expect(400);
      await patch(w.as.billing, id, { version: 1, unitPriceCents: 1_000_001 }).expect(400);
      expect(await t.prisma.charge.findUniqueOrThrow({ where: { id } })).toMatchObject({
        quantity: 1,
        unitPriceCents: 12_500,
        version: 1,
      });
    });

    it('is over once the claim is submitted', async () => {
      const { charges, claim } = await w.billedVisit();
      await as(w.as.billing).post(`${CLAIMS}/${claim!.id}/submit`).send({ version: 1 }).expect(200);
      const before = await contents();

      const changed = await patch(w.as.billing, charges[0]!.id, { version: 1, quantity: 2 });
      const voided = await voidIt(w.as.billing, charges[1]!.id);

      expect([changed.status, changed.body.code]).toEqual([409, 'claim-already-submitted']);
      expect([voided.status, voided.body.code]).toEqual([409, 'claim-already-submitted']);
      expect(await contents()).toEqual(before);
    });

    it('keeps the charge and the claim in step when a change and a submission arrive together', async () => {
      const { visit, charges, claim } = await w.billedVisit();
      // Both callers are billing staff, so one sign-in serves both requests.
      caller = w.as.billing;

      const [changed, submitted] = await Promise.all([
        t.http().patch(`${CHARGES}/${charges[1]!.id}`).send({ version: 1, quantity: 5 }),
        t.http().post(`${CLAIMS}/${claim!.id}/submit`).send({ version: 1 }),
      ]);

      // Either the change came first and the submission held an outdated version, or the
      // claim went out first and the charge stays as it was sent.
      const refused = changed.status === 200 ? submitted : changed;
      const outcome = [changed.status, submitted.status, refused.body.code];
      expect([
        [200, 409, 'outdated-version'],
        [409, 200, 'claim-already-submitted'],
      ]).toContainEqual(outcome);
      const after = await claimOf(visit.id);
      const amount = changed.status === 200 ? 17_500 : 7_000;
      expect(after.billedCents).toBe(12_500 + amount);
      expect(after.lines.map((line) => line.amountCents)).toEqual([12_500, amount]);
      const row = await t.prisma.charge.findUniqueOrThrow({ where: { id: charges[1]!.id } });
      expect(row.amountCents).toBe(amount);
    });
  });

  describe('voiding', () => {
    it('keeps the charge with who, when and why, and takes its line off the draft claim', async () => {
      const { visit, charges } = await w.billedVisit();
      const [office, vaccine] = charges;

      const { body } = await voidIt(w.as.billing, vaccine!.id, { reason: '  Not given  ' }).expect(
        200,
      );

      expect(body).toMatchObject({
        id: vaccine!.id,
        status: 'voided',
        voidedReason: 'Not given',
        voidedAt: expect.any(String),
        amountCents: 7_000,
        version: 2,
      });
      expect(await t.prisma.charge.findUniqueOrThrow({ where: { id: vaccine!.id } })).toMatchObject(
        { status: 'voided', voidedByAccountId: w.staff.billing.account.id },
      );
      const claim = await claimOf(visit.id);
      expect(claim).toMatchObject({ billedCents: 12_500, version: 2 });
      expect(claim.lines.map((line) => line.chargeId)).toEqual([office!.id]);
      expect(await audits('charge:void')).toMatchObject([
        { actorAccountId: w.staff.billing.account.id, resourceId: vaccine!.id },
      ]);
      expect(await audits('charge:update')).toEqual([]);
    });

    it('answers a repeat with the voided charge, and changes nothing', async () => {
      const { charges } = await w.billedVisit();
      const first = await voidIt(w.as.billing, charges[0]!.id).expect(200);
      const before = await contents();

      const again = await voidIt(w.as.billing, charges[0]!.id, { reason: 'Another reason' });

      expect(again.status).toBe(200);
      expect(again.body).toEqual(first.body);
      expect(await contents()).toEqual(before);
      expect(await audits('charge:void')).toHaveLength(1);
    });

    it('needs a reason', async () => {
      const { charges } = await w.billedVisit();

      await voidIt(w.as.billing, charges[0]!.id, {}).expect(400);
      await voidIt(w.as.billing, charges[0]!.id, { reason: '   ' }).expect(400);
      expect(await t.prisma.charge.count({ where: { status: 'voided' } })).toBe(0);
    });

    it('leaves a voided charge closed to changes', async () => {
      const { charges } = await w.billedVisit();
      await voidIt(w.as.billing, charges[0]!.id).expect(200);

      const { body } = await patch(w.as.billing, charges[0]!.id, {
        version: 2,
        quantity: 2,
      }).expect(409);

      expect(body.code).toBe('charge-voided');
    });
  });

  describe('access', () => {
    it('is for billing staff of the visit’s clinic, and for nobody else', async () => {
      const { charges } = await w.billedVisit();
      const id = charges[0]!.id;
      const before = await contents();
      const change = { version: 1, quantity: 2 };

      for (const role of ['physician', 'nurse', 'front_desk', 'clinic_admin'] as const) {
        await patch(w.as[role], id, change).expect(403);
        await voidIt(w.as[role], id).expect(403);
      }
      await patch(w.as.system_admin, id, change).expect(403);
      await patch(w.as.patient, id, change).expect(403);
      await patch(await w.southBilling(), id, change).expect(403);
      await voidIt(await w.southBilling(), id).expect(403);

      expect(await contents()).toEqual(before);
      const refused = await t.prisma.auditEvent.findMany({
        where: { action: 'charge:update', outcome: 'denied', patientId: w.patient.id },
      });
      // The two from the south clinic, where the guard lets billing staff through.
      expect(refused).toHaveLength(2);
    });

    it('answers 404 for a charge of another clinic group', async () => {
      const { charges } = await w.billedVisit();
      const stranger = await w.foreignBilling();
      const before = await contents();

      const changed = await patch(stranger, charges[0]!.id, { version: 1, quantity: 2 });
      const voided = await voidIt(stranger, charges[0]!.id);

      expect([changed.status, changed.body.code]).toEqual([404, 'charge-not-found']);
      expect([voided.status, voided.body.code]).toEqual([404, 'charge-not-found']);
      expect(await contents()).toEqual(before);
    });
  });
});
