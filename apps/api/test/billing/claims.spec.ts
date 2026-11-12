import { startApp, type TenantContext, type TestApp } from '../app';
import { billingWorld, CHARGES, CLAIMS, type BillingWorld } from './world';

describe('claims', () => {
  let t: TestApp;
  let w: BillingWorld;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  const list = (ctx: TenantContext, query: Record<string, string | number> = {}) => {
    const all = { clinicId: w.north.id, ...query };
    const text = new URLSearchParams(Object.entries(all).map(([key, value]) => [key, `${value}`]));
    return as(ctx).get(`${CLAIMS}?${text}`);
  };
  const read = (ctx: TenantContext, id: string) => as(ctx).get(`${CLAIMS}/${id}`);
  const submit = (ctx: TenantContext, id: string, version = 1) =>
    as(ctx).post(`${CLAIMS}/${id}/submit`).send({ version });
  const correct = (ctx: TenantContext, id: string) => as(ctx).post(`${CLAIMS}/${id}/correct`);
  const audits = (action: string) =>
    t.prisma.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } });
  const ready = () => t.prisma.outboxEvent.findMany({ where: { type: 'claim.ready' } });
  /** What submitting and correcting write to, to show that a request changed nothing. */
  const contents = async () => ({
    claims: await t.prisma.claim.findMany({ orderBy: { id: 'asc' } }),
    lines: await t.prisma.claimLine.findMany({ orderBy: { id: 'asc' } }),
    history: await t.prisma.claimEvent.findMany({ orderBy: { id: 'asc' } }),
    ready: await ready(),
  });

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await billingWorld(t);
  });

  describe('the worklist', () => {
    it('shows a clinic’s claims newest first, a page at a time, with how many there are', async () => {
      const first = await w.billedVisit();
      const second = await w.billedVisit([{ code: 'OV-20', quantity: 1 }]);
      const third = await w.billedVisit([{ code: 'VAC.FLU', quantity: 1 }]);

      const one = await list(w.as.billing, { pageSize: 2 }).expect(200);
      const two = await list(w.as.billing, { pageSize: 2, page: 2 }).expect(200);
      const three = await list(w.as.billing, { pageSize: 2, page: 3 }).expect(200);

      expect(one.body).toMatchObject({ page: 1, pageSize: 2, total: 3 });
      expect(one.body.items.map((item: { id: string }) => item.id)).toEqual([
        third.claim!.id,
        second.claim!.id,
      ]);
      expect(two.body).toEqual({
        page: 2,
        pageSize: 2,
        total: 3,
        items: [
          {
            id: first.claim!.id,
            visitId: first.visit.id,
            patientId: w.patient.id,
            clinicId: w.north.id,
            serviceDate: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
            status: 'draft',
            payer: { code: 'NORTHSTAR', name: 'Northstar Mutual' },
            billedCents: 19_500,
            paidCents: null,
            patientOwesCents: null,
            submittedAt: null,
            replacesClaimId: null,
            version: 1,
          },
        ],
      });
      expect(three.body).toEqual({ page: 3, pageSize: 2, total: 3, items: [] });
    });

    it('answers with 25 claims of every status unless asked otherwise', async () => {
      const { claim } = await w.billedVisit();

      const { body } = await list(w.as.billing).expect(200);

      expect(body).toMatchObject({ page: 1, pageSize: 25, total: 1, items: [{ id: claim!.id }] });
    });

    it('can be narrowed to one status', async () => {
      const draft = await w.billedVisit();
      const sent = await w.billedVisit();
      await submit(w.as.billing, sent.claim!.id).expect(200);

      const drafts = await list(w.as.billing, { status: 'draft' }).expect(200);
      const submitted = await list(w.as.billing, { status: 'submitted' }).expect(200);
      const paid = await list(w.as.billing, { status: 'paid' }).expect(200);

      expect(drafts.body).toMatchObject({ total: 1, items: [{ id: draft.claim!.id }] });
      expect(submitted.body).toMatchObject({ total: 1, items: [{ id: sent.claim!.id }] });
      expect(paid.body).toMatchObject({ total: 0, items: [] });
    });

    it('records one audit entry with the claims it showed', async () => {
      const { claim } = await w.billedVisit();

      await list(w.as.clinic_admin).expect(200);

      expect(await audits('claim:read')).toMatchObject([
        {
          actorAccountId: w.staff.clinic_admin.account.id,
          resourceType: 'claim',
          resourceIds: [claim!.id],
          clinicId: w.north.id,
          outcome: 'allowed',
        },
      ]);
    });

    it('is for billing staff and admins of that clinic', async () => {
      await w.billedVisit();

      for (const role of ['physician', 'nurse', 'front_desk', 'system_admin', 'patient'] as const) {
        await list(w.as[role]).expect(403);
      }
      const south = await w.southBilling();
      await list(south).expect(403);
      const own = await list(south, { clinicId: w.south.id }).expect(200);

      expect(own.body).toMatchObject({ total: 0, items: [] });
      expect(await audits('claim:read')).toMatchObject([
        { outcome: 'denied', resourceType: 'route' },
        { outcome: 'denied', resourceType: 'route' },
        { outcome: 'denied', resourceType: 'route' },
        { outcome: 'denied', resourceType: 'route' },
        { outcome: 'denied', resourceType: 'route' },
        { outcome: 'denied', resourceType: 'claim', clinicId: w.north.id },
        { outcome: 'allowed', resourceIds: [] },
      ]);
    });

    it('shows nothing of another clinic group', async () => {
      await w.billedVisit();
      const stranger = await w.foreignBilling();

      await list(stranger).expect(403);
    });

    it('refuses a query without a clinic, an unknown status, and a page before the first', async () => {
      await as(w.as.billing).get(CLAIMS).expect(400);
      await list(w.as.billing, { status: 'lost' }).expect(400);
      await list(w.as.billing, { page: 0 }).expect(400);
      await list(w.as.billing, { pageSize: 101 }).expect(400);
    });
  });

  describe('reading one', () => {
    it('shows the claim with its lines and its history', async () => {
      const { visit, charges, claim } = await w.billedVisit();

      const { body } = await read(w.as.clinic_admin, claim!.id).expect(200);

      expect(body).toEqual({
        id: claim!.id,
        visitId: visit.id,
        patientId: w.patient.id,
        clinicId: w.north.id,
        serviceDate: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
        status: 'draft',
        payer: { code: 'NORTHSTAR', name: 'Northstar Mutual' },
        memberNumber: 'NS-1001',
        groupNumber: 'G-7',
        billedCents: 19_500,
        paidCents: null,
        patientOwesCents: null,
        submittedAt: null,
        replacesClaimId: null,
        replacedByClaimId: null,
        version: 1,
        lines: expect.any(Array),
        history: [{ status: 'draft', at: expect.any(String), byAccountId: null }],
      });
      const byCode = [...body.lines].sort((a, b) => a.code.localeCompare(b.code));
      expect(byCode).toEqual([
        {
          chargeId: charges[0]!.id,
          code: 'OV-20',
          description: 'Office visit, 20 minutes',
          quantity: 1,
          unitPriceCents: 12_500,
          amountCents: 12_500,
          chargeStatus: 'billable',
        },
        {
          chargeId: charges[1]!.id,
          code: 'VAC.FLU',
          description: 'Influenza vaccine, one dose',
          quantity: 2,
          unitPriceCents: 3_500,
          amountCents: 7_000,
          chargeStatus: 'billable',
        },
      ]);
      expect(await audits('claim:read')).toMatchObject([
        {
          actorAccountId: w.staff.clinic_admin.account.id,
          resourceId: claim!.id,
          patientId: w.patient.id,
          clinicId: w.north.id,
          fieldGroups: ['insurance'],
        },
      ]);
    });

    it('is refused to billing staff of another clinic, and recorded', async () => {
      const { claim } = await w.billedVisit();

      await read(await w.southBilling(), claim!.id).expect(403);

      expect(await audits('claim:read')).toMatchObject([
        { outcome: 'denied', patientId: w.patient.id },
      ]);
    });

    it('is refused where the patient is known and the visit was elsewhere', async () => {
      const { claim } = await w.billedVisit();
      // Nora is registered at the south clinic too now. Her visit was still at the north one.
      await t.prisma.patientClinic.create({
        data: { clinicGroupId: w.group.id, patientId: w.patient.id, clinicId: w.south.id },
      });

      await read(await w.southBilling(), claim!.id).expect(403);

      expect(await audits('claim:read')).toMatchObject([
        { outcome: 'denied', resourceType: 'claim', resourceId: claim!.id, clinicId: w.north.id },
      ]);
    });

    it('answers 404 for a claim of another clinic group, and for none at all', async () => {
      const { claim } = await w.billedVisit();

      const foreign = await read(await w.foreignBilling(), claim!.id);
      const missing = await read(w.as.billing, '0197a5b0-0000-7000-8000-00000000c1a1');

      expect([foreign.status, foreign.body.code]).toEqual([404, 'claim-not-found']);
      expect([missing.status, missing.body.code]).toEqual([404, 'claim-not-found']);
    });
  });

  describe('submitting', () => {
    it('marks the draft as submitted, and publishes claim.ready for the clearinghouse', async () => {
      const { visit, claim } = await w.billedVisit();

      const { body } = await submit(w.as.billing, claim!.id).expect(200);

      expect(body).toMatchObject({
        id: claim!.id,
        status: 'submitted',
        submittedAt: expect.any(String),
        billedCents: 19_500,
        version: 2,
        history: [
          { status: 'draft', byAccountId: null },
          { status: 'submitted', byAccountId: w.staff.billing.account.id },
        ],
      });
      const published = await ready();
      expect(published).toMatchObject([{ clinicGroupId: w.group.id, publishedAt: null }]);
      expect(published[0]?.payload).toEqual({
        claimId: claim!.id,
        visitId: visit.id,
        clinicId: w.north.id,
        patientId: w.patient.id,
      });
      expect(await audits('claim:submit')).toMatchObject([
        {
          actorAccountId: w.staff.billing.account.id,
          resourceType: 'claim',
          resourceId: claim!.id,
          patientId: w.patient.id,
          clinicId: w.north.id,
        },
      ]);
    });

    it('refuses an outdated version, and a claim that is no longer a draft', async () => {
      const { charges, claim } = await w.billedVisit();
      await as(w.as.billing)
        .patch(`${CHARGES}/${charges[0]!.id}`)
        .send({ version: 1, quantity: 2 })
        .expect(200);

      const outdated = await submit(w.as.billing, claim!.id, 1);
      expect([outdated.status, outdated.body.code]).toEqual([409, 'outdated-version']);
      expect(await ready()).toEqual([]);

      await submit(w.as.billing, claim!.id, 2).expect(200);
      const before = await contents();
      const again = await submit(w.as.billing, claim!.id, 3);

      expect([again.status, again.body.code]).toEqual([409, 'claim-not-draft']);
      expect(await contents()).toEqual(before);
      expect(before.ready).toHaveLength(1);
    });

    it('submits once when two requests arrive together', async () => {
      const { claim } = await w.billedVisit();
      caller = w.as.billing;
      const send = () => t.http().post(`${CLAIMS}/${claim!.id}/submit`).send({ version: 1 });

      const answers = await Promise.all([send(), send(), send()]);

      expect(answers.map(({ status }) => status).sort()).toEqual([200, 409, 409]);
      expect(await ready()).toHaveLength(1);
      expect(await t.prisma.claimEvent.count({ where: { status: 'submitted' } })).toBe(1);
      expect(await audits('claim:submit')).toHaveLength(1);
    });

    it('waits for every charge to have a price', async () => {
      const { charges, claim } = await w.billedVisit([
        { code: 'OV-20', quantity: 1 },
        { code: 'XRAY-9', quantity: 1 },
      ]);
      const before = await contents();

      const refused = await submit(w.as.billing, claim!.id);

      expect([refused.status, refused.body.code]).toEqual([422, 'charge-unpriced']);
      expect(await contents()).toEqual(before);

      await as(w.as.billing)
        .patch(`${CHARGES}/${charges[1]!.id}`)
        .send({ version: 1, unitPriceCents: 8_000 })
        .expect(200);
      const { body } = await submit(w.as.billing, claim!.id, 2).expect(200);
      expect(body).toMatchObject({ status: 'submitted', billedCents: 20_500 });
    });

    it('refuses a claim whose charges were all voided', async () => {
      const { charges, claim } = await w.billedVisit([{ code: 'OV-20', quantity: 1 }]);
      await as(w.as.billing)
        .post(`${CHARGES}/${charges[0]!.id}/void`)
        .send({ reason: 'Entered for the wrong patient' })
        .expect(200);

      const { status, body } = await submit(w.as.billing, claim!.id, 2);

      expect([status, body.code]).toEqual([422, 'claim-empty']);
      expect(await ready()).toEqual([]);
    });

    it('is for billing staff of the visit’s clinic alone', async () => {
      const { claim } = await w.billedVisit();
      const before = await contents();

      for (const role of ['physician', 'nurse', 'front_desk', 'clinic_admin'] as const) {
        await submit(w.as[role], claim!.id).expect(403);
        await correct(w.as[role], claim!.id).expect(403);
      }
      await submit(w.as.system_admin, claim!.id).expect(403);
      await submit(w.as.patient, claim!.id).expect(403);
      await submit(await w.southBilling(), claim!.id).expect(403);
      await correct(await w.southBilling(), claim!.id).expect(403);
      const stranger = await w.foreignBilling();
      await submit(stranger, claim!.id).expect(404);
      await correct(stranger, claim!.id).expect(404);

      expect(await contents()).toEqual(before);
    });
  });

  describe('correcting', () => {
    it('makes a new draft that replaces a rejected claim, and leaves that one as it was sent', async () => {
      const { visit, charges, claim } = await w.billedVisit();
      await submit(w.as.billing, claim!.id).expect(200);
      const rejected = await w.reject(claim!.id);

      const { body } = await correct(w.as.billing, claim!.id).expect(201);

      expect(body).toMatchObject({
        visitId: visit.id,
        status: 'draft',
        replacesClaimId: claim!.id,
        replacedByClaimId: null,
        billedCents: 19_500,
        submittedAt: null,
        memberNumber: 'NS-1001',
        version: 1,
        history: [{ status: 'draft', byAccountId: w.staff.billing.account.id }],
      });
      expect(body.id).not.toBe(claim!.id);
      expect(body.lines.map((line: { chargeId: string }) => line.chargeId).sort()).toEqual(
        charges.map(({ id }) => id).sort(),
      );
      const old = await read(w.as.billing, claim!.id).expect(200);
      expect(old.body).toMatchObject({
        status: 'rejected',
        replacedByClaimId: body.id,
        billedCents: 19_500,
        version: rejected.version,
      });
      expect(old.body.lines).toHaveLength(2);
      expect(await audits('claim:correct')).toMatchObject([
        { actorAccountId: w.staff.billing.account.id, resourceId: body.id, clinicId: w.north.id },
      ]);
      expect(await ready()).toHaveLength(1);
    });

    it('bills the charges and the policy as they are now, and opens the charges to changes again', async () => {
      const { charges, claim } = await w.billedVisit();
      await submit(w.as.billing, claim!.id).expect(200);
      await w.reject(claim!.id);
      await as(w.as.billing)
        .patch(`${CHARGES}/${charges[1]!.id}`)
        .send({ version: 1, quantity: 1 })
        .expect(409);
      // The front desk mends the member number that the insurer did not know.
      await t.prisma.insurancePolicy.update({
        where: { id: w.policy.id },
        data: { memberNumber: 'NS-1001-A' },
      });

      const draft = await correct(w.as.billing, claim!.id).expect(201);
      await as(w.as.billing)
        .patch(`${CHARGES}/${charges[1]!.id}`)
        .send({ version: 1, quantity: 1 })
        .expect(200);
      const sent = await submit(w.as.billing, draft.body.id, 2).expect(200);

      expect(sent.body).toMatchObject({
        status: 'submitted',
        memberNumber: 'NS-1001-A',
        billedCents: 16_000,
      });
      const old = await t.prisma.claim.findUniqueOrThrow({
        where: { id: claim!.id },
        include: { lines: true },
      });
      expect(old).toMatchObject({ memberNumber: 'NS-1001', billedCents: 19_500 });
      expect(old.lines.map((line) => line.amountCents).sort()).toEqual([12_500, 7_000].sort());
    });

    it('answers a repeat with the draft that exists', async () => {
      const { claim } = await w.billedVisit();
      await submit(w.as.billing, claim!.id).expect(200);
      await w.reject(claim!.id);
      const first = await correct(w.as.billing, claim!.id).expect(201);
      const before = await contents();

      const again = await correct(w.as.billing, claim!.id).expect(201);

      expect(again.body).toEqual(first.body);
      expect(await contents()).toEqual(before);
    });

    it('makes one correction when two requests arrive together', async () => {
      const { claim } = await w.billedVisit();
      await submit(w.as.billing, claim!.id).expect(200);
      await w.reject(claim!.id);
      caller = w.as.billing;
      const send = () => t.http().post(`${CLAIMS}/${claim!.id}/correct`);

      const answers = await Promise.all([send(), send()]);

      expect(answers.map(({ status }) => status)).toEqual([201, 201]);
      expect(answers[0]?.body.id).toBe(answers[1]?.body.id);
      expect(await t.prisma.claim.count()).toBe(2);
    });

    it('is only for a rejected claim', async () => {
      const { claim } = await w.billedVisit();

      const draft = await correct(w.as.billing, claim!.id);
      await submit(w.as.billing, claim!.id).expect(200);
      const submitted = await correct(w.as.billing, claim!.id);

      expect([draft.status, draft.body.code]).toEqual([409, 'claim-not-rejected']);
      expect([submitted.status, submitted.body.code]).toEqual([409, 'claim-not-rejected']);
      expect(await t.prisma.claim.count()).toBe(1);
    });

    it('needs a primary policy on the day of the visit', async () => {
      const { claim } = await w.billedVisit();
      await submit(w.as.billing, claim!.id).expect(200);
      await w.reject(claim!.id);
      // The policy turns out to have ended before the visit.
      await t.prisma.insurancePolicy.update({
        where: { id: w.policy.id },
        data: { validFrom: new Date('2020-01-01'), validTo: new Date('2020-12-31') },
      });

      const { status, body } = await correct(w.as.billing, claim!.id);

      expect([status, body.code]).toEqual([422, 'no-primary-policy']);
      expect(await t.prisma.claim.count()).toBe(1);
    });
  });
});
