import type { Prisma } from '@wardline/db';
import { startApp, type TestApp } from '../app';
import { clinicGroup } from '../scheduling/world';

describe('the order tables', () => {
  let t: TestApp;
  let visit: Awaited<ReturnType<TestApp['make']['visit']>>;
  let author: { id: string };
  const line = (order: { id: string; clinicGroupId: string }) => ({
    clinicGroupId: order.clinicGroupId,
    orderId: order.id,
  });
  const typed = {
    medication: 'Test medication B',
    directions: 'Typed',
    quantity: '1',
    refills: '0',
  };

  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    const w = await clinicGroup(t.make);
    const patient = await t.make.patient(w.group, [w.north]);
    const type = await t.make.appointmentType(w.group);
    const of = { patient, clinic: w.north, provider: w.provider, type };
    visit = await t.make.visit(await t.make.appointment(of, { status: 'checked_in' }));
    author = w.staff.physician.account;
  });

  it('let the lines of a draft be replaced', async () => {
    const order = await t.make.order(visit, author);
    await t.prisma.prescriptionItem.deleteMany({ where: line(order) });
    await t.prisma.prescriptionItem.create({ data: { ...line(order), position: 0, ...typed } });
    await t.prisma.labOrderItem.create({ data: { ...line(order), position: 0, test: 'Test' } });

    const lines = await t.prisma.prescriptionItem.findMany({ where: line(order) });
    expect(lines).toMatchObject([typed]);
  });

  it.each(['signed', 'sent', 'completed', 'cancelled'] as const)(
    'keep the lines of a %s order as they are',
    async (status) => {
      const order = await t.make.order(visit, author, { status });
      const lines = () => t.prisma.prescriptionItem.findMany({ where: line(order) });
      const before = await lines();
      expect(before).toHaveLength(1);

      await expect(
        t.prisma.prescriptionItem.updateMany({ where: line(order), data: { quantity: '2' } }),
      ).rejects.toThrow();
      await expect(t.prisma.prescriptionItem.deleteMany({ where: line(order) })).rejects.toThrow();
      await expect(
        t.prisma.prescriptionItem.create({ data: { ...line(order), position: 1, ...typed } }),
      ).rejects.toThrow();
      await expect(
        t.prisma.labOrderItem.create({ data: { ...line(order), position: 0, test: 'Test' } }),
      ).rejects.toThrow();
      expect(await lines()).toEqual(before);
    },
  );

  it('do not let a line be moved out of a signed order into a draft', async () => {
    const signed = await t.make.order(visit, author, { status: 'signed' });
    const draft = await t.make.order(visit, author);
    const [stay] = await t.prisma.prescriptionItem.findMany({ where: line(signed) });

    // The row would belong to a draft, but the signed order would lose a line.
    await expect(
      t.prisma.prescriptionItem.update({
        where: { id: stay.id },
        data: { orderId: draft.id, position: 9 },
      }),
    ).rejects.toThrow();
    expect(await t.prisma.prescriptionItem.findMany({ where: line(signed) })).toEqual([stay]);
    expect(await t.prisma.prescriptionItem.count({ where: line(draft) })).toBe(1);
  });

  it('do not let a signed order return to draft or change what it is', async () => {
    const order = await t.make.order(visit, author, { kind: 'prescription', status: 'signed' });
    const change = (data: Prisma.OrderUncheckedUpdateInput) =>
      t.prisma.order.update({ where: { id: order.id }, data });

    // Two plain updates that would undo the signature, or make it a lab request with no lines.
    await expect(
      change({ status: 'draft', signedAt: null, signedByAccountId: null }),
    ).rejects.toThrow();
    await expect(change({ kind: 'lab' })).rejects.toThrow();
    await expect(change({ orderedByAccountId: visit.patientId })).rejects.toThrow();
    expect(await t.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      status: 'signed',
      kind: 'prescription',
      signedByAccountId: author.id,
    });

    // The status still moves on, and the cancellation, partner_ref and version are free.
    await change({ status: 'sent', partnerRef: 'LAB-1', version: { increment: 1 } });
    expect(await t.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      status: 'sent',
      partnerRef: 'LAB-1',
    });
  });

  it('want a signature, a cancellation and a release named in full, and only when they happened', async () => {
    const order = await t.make.order(visit, author);
    const change = (data: Prisma.OrderUncheckedUpdateInput) =>
      t.prisma.order.update({ where: { id: order.id }, data });
    const now = new Date();

    await expect(change({ status: 'signed' })).rejects.toThrow();
    await expect(change({ signedAt: now, signedByAccountId: author.id })).rejects.toThrow();
    await expect(change({ status: 'signed', signedAt: now })).rejects.toThrow();
    await expect(change({ status: 'cancelled', cancelledAt: now })).rejects.toThrow();
    await expect(change({ cancelledReason: 'Typed' })).rejects.toThrow();

    const result = {
      ...line(order),
      testText: 'Test panel',
      valueText: '1.0',
      reportedAt: now,
    };
    await expect(
      t.prisma.labResult.create({ data: { ...result, releasedAt: now } }),
    ).rejects.toThrow();
    await t.prisma.labResult.create({ data: result });
    expect(await t.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      status: 'draft',
      signedAt: null,
      cancelledAt: null,
    });
  });
});
