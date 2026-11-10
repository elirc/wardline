import { randomUUID } from 'node:crypto';
import { OrdersService } from '../../src/modules/orders';
import { attempt, ok, refused } from '../../src/modules/orders/result';
import { AuditService } from '../../src/platform/audit';
import { Database } from '../../src/platform/database';
import { startApp, type TestApp } from '../app';
import { ordersWorld, PILLS, type OrdersWorld } from './world';

describe('what the orders service answers', () => {
  let t: TestApp;
  let w: OrdersWorld;
  let db: Database;
  let audit: AuditService;
  let orders: OrdersService;
  const partnerRef = async (id: string) =>
    (await t.prisma.order.findUniqueOrThrow({ where: { id } })).partnerRef;

  beforeAll(async () => {
    t = await startApp();
    db = t.app.get(Database);
    audit = t.app.get(AuditService);
    orders = t.app.get(OrdersService);
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await ordersWorld(t);
  });

  describe('a transaction', () => {
    it('keeps what it wrote when the answer is a value', async () => {
      const order = await t.make.order(w.visit, w.staff.nurse.account);
      const result = await attempt(db, w.as.physician, async (tx) => {
        await tx.order.updateMany({ where: { id: order.id }, data: { partnerRef: 'kept' } });
        return ok('done');
      });
      expect(result).toEqual({ ok: true, value: 'done' });
      expect(await partnerRef(order.id)).toBe('kept');
    });

    it('rolls back what it wrote before a refusal, and keeps the audit entry', async () => {
      const order = await t.make.order(w.visit, w.staff.nurse.account);
      const result = await attempt(db, w.as.physician, async (tx) => {
        await tx.order.updateMany({ where: { id: order.id }, data: { partnerRef: 'lost' } });
        await tx.outboxEvent.create({
          data: { type: 'order.signed', clinicGroupId: w.group.id, payload: {} },
        });
        await audit.recordAlways(w.as.physician, tx, {
          action: 'order:sign',
          resourceType: 'order',
          resourceId: order.id,
          outcome: 'denied',
        });
        return refused('invalid-transition');
      });

      expect(result).toEqual({ ok: false, reason: 'invalid-transition' });
      expect(await partnerRef(order.id)).toBeNull();
      expect(await t.prisma.outboxEvent.count()).toBe(0);
      expect(await t.prisma.auditEvent.findMany()).toMatchObject([
        { action: 'order:sign', resourceId: order.id, outcome: 'denied' },
      ]);
    });

    it('rolls back and passes on whatever breaks', async () => {
      const order = await t.make.order(w.visit, w.staff.nurse.account);
      const work = attempt(db, w.as.physician, async (tx) => {
        await tx.order.updateMany({ where: { id: order.id }, data: { partnerRef: 'lost' } });
        throw new Error('broken');
      });
      await expect(work).rejects.toThrow('broken');
      expect(await partnerRef(order.id)).toBeNull();
    });
  });

  describe('the service', () => {
    it('answers with the order when it did what was asked', async () => {
      const result = await orders.draft(w.as.nurse, w.visit.id, PILLS);
      expect(result).toMatchObject({ ok: true, value: { status: 'draft', version: 1 } });
    });

    it('answers with the reason when it did not, and throws nothing', async () => {
      const order = await t.make.order(w.visit, w.staff.nurse.account, { status: 'signed' });
      const elsewhere = await w.southPhysician();
      const { physician } = w.as;

      expect(await orders.read(physician, randomUUID())).toEqual(refused('order-not-found'));
      expect(await orders.read(elsewhere, order.id)).toEqual(refused('forbidden'));
      expect(await orders.forPatient(physician, randomUUID(), { limit: 25 })).toEqual(
        refused('patient-not-found'),
      );
      expect(
        await orders.forPatient(physician, w.patient.id, { limit: 25, cursor: 'no cursor' }),
      ).toEqual(refused('invalid-cursor'));
      expect(await orders.draft(physician, randomUUID(), PILLS)).toEqual(
        refused('visit-not-found'),
      );
      expect(await orders.sign(physician, order.id, { version: 7 })).toEqual(
        refused('outdated-version'),
      );
      expect(await orders.sign(physician, order.id, { version: order.version })).toEqual(
        refused('invalid-transition'),
      );
      await w.completeVisit();
      expect(await orders.draft(physician, w.visit.id, PILLS)).toEqual(refused('visit-not-open'));
    });
  });
});
