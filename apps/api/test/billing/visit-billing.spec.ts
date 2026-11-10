import type { DomainEvent } from '@wardline/events';
import { EventDelivery } from '../../src/platform/event-delivery';
import { startApp, type TenantContext, type TestApp } from '../app';
import { VISITS, visitWorld, type VisitWorld } from '../visits/world';

const CONSUMER = 'billing.visits';
const CODES = [
  { code: 'OV-20', quantity: 1 },
  { code: 'VAC.FLU', quantity: 2 },
];

describe('billing a completed visit', () => {
  let t: TestApp;
  let w: VisitWorld;
  let payer: Awaited<ReturnType<TestApp['make']['payer']>>;
  let caller: TenantContext | null = null;

  /** The physician completes the visit over HTTP, as the screen does. */
  const complete = async (visitId: string, serviceCodes: object[] = CODES) => {
    caller = w.as.physician;
    await t
      .http()
      .post(`${VISITS}/${visitId}/complete`)
      .send({ version: 1, serviceCodes })
      .expect(200);
  };
  /** A visit that the physician completed, with its event still waiting. */
  const completedVisit = async (serviceCodes: object[] = CODES, startsAt?: Date) => {
    const { visit, appointment } = await w.openVisit();
    if (startsAt) {
      // The patient was seen then. The visit was opened just now, as late as that may be.
      await t.prisma.appointment.update({
        where: { id: appointment.id },
        data: { startsAt, endsAt: new Date(startsAt.getTime() + 20 * 60_000) },
      });
    }
    await complete(visit.id, serviceCodes);
    return visit;
  };
  /** The event as the queue hands it to a worker. */
  const waitingEvent = async () => {
    const row = await t.prisma.outboxEvent.findFirstOrThrow({ where: { type: 'visit.completed' } });
    return { ...row, occurredAt: row.occurredAt.toISOString() } as unknown as DomainEvent;
  };
  const charges = () => t.prisma.charge.findMany({ orderBy: { code: 'asc' } });
  const claims = () =>
    t.prisma.claim.findMany({
      include: { lines: { orderBy: { code: 'asc' } }, events: true },
      orderBy: { id: 'asc' },
    });
  const systemAudits = () =>
    t.prisma.auditEvent.findMany({ where: { actorKind: 'system' }, orderBy: { id: 'asc' } });
  /** Everything billing writes, to show that something changed nothing. */
  const written = async () => ({
    charges: await charges(),
    claims: await claims(),
    audits: await systemAudits(),
  });

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await visitWorld(t);
    await t.make.serviceCode(w.group, { code: 'OV-20', unitPriceCents: 12_500 });
    await t.make.serviceCode(w.group, { code: 'VAC.FLU', unitPriceCents: 3_500 });
    payer = await t.make.payer(w.group, { code: 'NORTHSTAR', name: 'Northstar Mutual' });
  });

  it('makes the charges, a draft claim and the system’s audit entries from one completed visit', async () => {
    const policy = await t.make.policy(w.patient, payer, {
      memberNumber: 'NS-1001',
      groupNumber: 'G-7',
    });
    const visit = await completedVisit();
    expect(await written()).toEqual({ charges: [], claims: [], audits: [] });

    expect(await t.flushEvents()).toBe(1);

    const made = await charges();
    const of = { clinicGroupId: w.group.id, visitId: visit.id, patientId: w.patient.id };
    expect(made).toMatchObject([
      { ...of, code: 'OV-20', quantity: 1, unitPriceCents: 12_500, amountCents: 12_500 },
      { ...of, code: 'VAC.FLU', quantity: 2, unitPriceCents: 3_500, amountCents: 7_000 },
    ]);
    expect(made.map((charge) => [charge.status, charge.clinicId])).toEqual([
      ['billable', w.north.id],
      ['billable', w.north.id],
    ]);

    const [claim, ...others] = await claims();
    expect(others).toEqual([]);
    expect(claim).toMatchObject({
      ...of,
      clinicId: w.north.id,
      policyId: policy.id,
      payerCode: 'NORTHSTAR',
      payerName: 'Northstar Mutual',
      memberNumber: 'NS-1001',
      groupNumber: 'G-7',
      status: 'draft',
      billedCents: 19_500,
      paidCents: null,
      patientOwesCents: null,
      submittedAt: null,
      replacesClaimId: null,
      version: 1,
    });
    expect(claim?.lines).toMatchObject([
      { chargeId: made[0]?.id, code: 'OV-20', quantity: 1, amountCents: 12_500 },
      { chargeId: made[1]?.id, code: 'VAC.FLU', quantity: 2, amountCents: 7_000 },
    ]);
    expect(claim?.events).toMatchObject([{ status: 'draft', byAccountId: null }]);

    const audits = await systemAudits();
    const by = { actorAccountId: null, patientId: w.patient.id, clinicId: w.north.id };
    expect(audits).toMatchObject([
      { ...by, action: 'charge:create', resourceType: 'charge', outcome: 'allowed' },
      { ...by, action: 'claim:create', resourceType: 'claim', resourceId: claim?.id },
    ]);
    expect([...(audits[0]?.resourceIds ?? [])].sort()).toEqual(made.map(({ id }) => id).sort());
    expect(audits[1]?.fieldGroups).toEqual(['insurance']);
  });

  it('changes nothing when the same event is delivered again', async () => {
    await t.make.policy(w.patient, payer);
    await completedVisit();
    const event = await waitingEvent();
    await t.flushEvents();
    const before = await written();

    expect(await t.app.get(EventDelivery).deliver(CONSUMER, event)).toBe(false);

    expect(await written()).toEqual(before);
    expect(before.charges).toHaveLength(2);
  });

  it('bills the visit once when two workers get the event at the same moment', async () => {
    await t.make.policy(w.patient, payer);
    await completedVisit();
    const event = await waitingEvent();
    const delivery = t.app.get(EventDelivery);

    const handled = await Promise.all([
      delivery.deliver(CONSUMER, event),
      delivery.deliver(CONSUMER, event),
      delivery.deliver(CONSUMER, event),
    ]);

    expect(handled.sort()).toEqual([false, false, true]);
    const { charges: made, claims: sent, audits } = await written();
    expect(made).toHaveLength(2);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.lines).toHaveLength(2);
    expect(audits.map(({ action }) => action)).toEqual(['charge:create', 'claim:create']);
  });

  it('bills a visit once, even if a second event about it ever arrives', async () => {
    await t.make.policy(w.patient, payer);
    await completedVisit();
    const event = await waitingEvent();
    await t.flushEvents();
    const before = await written();

    const second = { ...event, id: '0197a5b0-0000-7000-8000-00000000b111' };
    expect(await t.app.get(EventDelivery).deliver(CONSUMER, second)).toBe(true);

    expect(await written()).toEqual(before);
  });

  it('writes nothing at all when the claim cannot be written', async () => {
    const policy = await t.make.policy(w.patient, payer);
    const visit = await completedVisit();
    // A claim that should not be there takes the place of the one the event would make.
    await t.prisma.claim.create({
      data: {
        clinicGroupId: w.group.id,
        visitId: visit.id,
        patientId: w.patient.id,
        clinicId: w.north.id,
        serviceDate: new Date('2026-11-09'),
        policyId: policy.id,
        payerCode: 'NORTHSTAR',
        payerName: 'Northstar Mutual',
        memberNumber: 'NS-1001',
        billedCents: 0,
      },
    });
    const event = await waitingEvent();

    await expect(t.app.get(EventDelivery).deliver(CONSUMER, event)).rejects.toThrow();

    expect(await charges()).toEqual([]);
    expect(await systemAudits()).toEqual([]);
    expect(await t.prisma.claimLine.count()).toBe(0);
    // Not marked as handled either, so the queue tries again.
    expect(await t.prisma.processedEvent.count({ where: { consumer: CONSUMER } })).toBe(0);
  });

  it('keeps a code that is not on the price list as an unpriced charge, on the claim at nothing', async () => {
    await t.make.policy(w.patient, payer);
    await completedVisit([
      { code: 'OV-20', quantity: 1 },
      { code: 'XRAY-9', quantity: 3 },
    ]);

    await t.flushEvents();

    expect(await charges()).toMatchObject([
      { code: 'OV-20', status: 'billable', amountCents: 12_500 },
      {
        code: 'XRAY-9',
        status: 'unpriced',
        serviceCodeId: null,
        quantity: 3,
        unitPriceCents: 0,
        amountCents: 0,
      },
    ]);
    const [claim] = await claims();
    expect(claim).toMatchObject({ status: 'draft', billedCents: 12_500 });
    expect(claim?.lines.map(({ code, amountCents }) => [code, amountCents])).toEqual([
      ['OV-20', 12_500],
      ['XRAY-9', 0],
    ]);
  });

  it('copies today’s price, which a later change to the price list does not touch', async () => {
    await t.make.policy(w.patient, payer);
    await completedVisit([{ code: 'OV-20', quantity: 2 }]);
    await t.flushEvents();

    await t.prisma.serviceCode.updateMany({
      where: { code: 'OV-20' },
      data: { unitPriceCents: 99_900 },
    });

    expect(await charges()).toMatchObject([{ unitPriceCents: 12_500, amountCents: 25_000 }]);
  });

  it('uses the price list of the visit’s own clinic group', async () => {
    const other = await t.make.group();
    await t.make.serviceCode(other, { code: 'OV-20', unitPriceCents: 1 });
    await t.make.serviceCode(other, { code: 'XRAY-9', unitPriceCents: 1 });
    await completedVisit([
      { code: 'OV-20', quantity: 1 },
      { code: 'XRAY-9', quantity: 1 },
    ]);

    await t.flushEvents();

    expect(await charges()).toMatchObject([
      { clinicGroupId: w.group.id, code: 'OV-20', status: 'billable', unitPriceCents: 12_500 },
      { clinicGroupId: w.group.id, code: 'XRAY-9', status: 'unpriced', unitPriceCents: 0 },
    ]);
    expect(await t.prisma.charge.count({ where: { clinicGroupId: other.id } })).toBe(0);
  });

  describe('the policy', () => {
    it('is not needed for charges: a patient without insurance gets them and no claim', async () => {
      await completedVisit();

      await t.flushEvents();

      expect(await charges()).toHaveLength(2);
      expect(await claims()).toEqual([]);
      expect((await systemAudits()).map(({ action }) => action)).toEqual(['charge:create']);
    });

    it('has to be the primary one: a secondary policy alone gets no claim', async () => {
      await t.make.policy(w.patient, payer, { priority: 'secondary' });
      await completedVisit();

      await t.flushEvents();

      expect(await charges()).toHaveLength(2);
      expect(await claims()).toEqual([]);
    });

    it('is the primary one, with a secondary policy beside it', async () => {
      const second = await t.make.payer(w.group);
      await t.make.policy(w.patient, second, { priority: 'secondary' });
      const primary = await t.make.policy(w.patient, payer);
      await completedVisit();

      await t.flushEvents();

      expect(await claims()).toMatchObject([{ policyId: primary.id, payerCode: 'NORTHSTAR' }]);
    });

    it('is the one of the day of the appointment on the clinic’s calendar, however late the visit is opened and completed', async () => {
      // 22:30 on 31 October in Chicago, which is already 1 November in UTC.
      const startsAt = new Date('2026-11-01T03:30:00Z');
      const october = await t.make.policy(w.patient, payer, {
        validFrom: new Date('2026-01-01'),
        validTo: new Date('2026-10-31'),
      });
      const later = await t.make.payer(w.group, { code: 'LATER' });
      await t.make.policy(w.patient, later, { validFrom: new Date('2026-11-01') });
      await completedVisit(CODES, startsAt);

      await t.flushEvents();

      const [claim] = await claims();
      expect(claim).toMatchObject({ policyId: october.id, payerCode: 'NORTHSTAR' });
      expect(claim?.serviceDate.toISOString().slice(0, 10)).toBe('2026-10-31');
    });

    it('does not count once it has ended, or before it begins', async () => {
      await t.make.policy(w.patient, payer, {
        validFrom: new Date('2020-01-01'),
        validTo: new Date('2020-12-31'),
      });
      await t.make.policy(w.patient, payer, { validFrom: new Date('2090-01-01') });
      await completedVisit();

      await t.flushEvents();

      expect(await charges()).toHaveLength(2);
      expect(await claims()).toEqual([]);
    });
  });

  it('makes nothing from a visit without service codes', async () => {
    await t.make.policy(w.patient, payer);
    await completedVisit([]);

    expect(await t.flushEvents()).toBe(1);

    expect(await written()).toEqual({ charges: [], claims: [], audits: [] });
  });
});
