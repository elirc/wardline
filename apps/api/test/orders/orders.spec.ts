import { randomUUID } from 'node:crypto';
import type { Order } from '@wardline/contracts';
import { startApp, type TenantContext, type TestApp } from '../app';
import { BLOOD, ORDERS, ordersWorld, PILLS, type OrdersWorld } from './world';

describe('orders', () => {
  let t: TestApp;
  let w: OrdersWorld;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  const draft = (ctx: TenantContext, body: object = PILLS, visitId = w.visit.id) =>
    as(ctx).post(`/api/v1/visits/${visitId}/orders`).send(body);
  /** A draft that the nurse wrote. */
  const drafted = async (body: object = PILLS) =>
    (await draft(w.as.nurse, body).expect(201)).body as Order;
  const rewrite = (ctx: TenantContext, id: string, body: object) =>
    as(ctx).patch(`${ORDERS}/${id}`).send(body);
  const sign = (ctx: TenantContext, id: string, version = 1) =>
    as(ctx).post(`${ORDERS}/${id}/sign`).send({ version });
  const cancel = (ctx: TenantContext, id: string, version = 1, reason = 'Written twice') =>
    as(ctx).post(`${ORDERS}/${id}/cancel`).send({ version, reason });
  const read = (ctx: TenantContext, id: string) => as(ctx).get(`${ORDERS}/${id}`);
  const list = (ctx: TenantContext, query = '') =>
    as(ctx).get(`/api/v1/patients/${w.patient.id}/orders${query}`);

  const row = (id: string) => t.prisma.order.findUniqueOrThrow({ where: { id } });
  const audits = (action: string, outcome: 'allowed' | 'denied' = 'allowed') =>
    t.prisma.auditEvent.findMany({ where: { action, outcome }, orderBy: { occurredAt: 'asc' } });
  const events = () => t.prisma.outboxEvent.findMany({ orderBy: { id: 'asc' } });
  const accountOf = (role: 'physician' | 'nurse') => w.staff[role].account.id;

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await ordersWorld(t);
  });

  describe('drafting', () => {
    it('keeps a prescription as it was typed, and names who wrote it', async () => {
      const typed = { ...PILLS.items[0], quantity: '  30 tablets, no more ' };
      const { body } = await draft(w.as.nurse, { ...PILLS, items: [typed] }).expect(201);

      expect(body).toEqual({
        id: expect.any(String),
        visitId: w.visit.id,
        patientId: w.patient.id,
        clinicId: w.north.id,
        kind: 'prescription',
        status: 'draft',
        items: [{ ...PILLS.items[0], quantity: '30 tablets, no more' }],
        orderedBy: accountOf('nurse'),
        signedBy: null,
        signedAt: null,
        cancelledBy: null,
        cancelledAt: null,
        cancelledReason: null,
        partnerRef: null,
        createdAt: expect.any(String),
        version: 1,
      });
      expect(await audits('order:draft')).toMatchObject([
        {
          resourceType: 'order',
          resourceId: body.id,
          patientId: w.patient.id,
          clinicId: w.north.id,
          actorAccountId: accountOf('nurse'),
          actorRoles: ['nurse'],
        },
      ]);
      // A draft is nobody's business yet.
      expect(await events()).toEqual([]);
    });

    it('keeps the tests of a lab request in the order they were typed', async () => {
      const { body } = await draft(w.as.physician, BLOOD).expect(201);
      expect(body).toMatchObject({
        kind: 'lab',
        items: [
          { test: 'Test panel A', note: null },
          { test: 'Test panel B', note: 'Typed beside the second' },
        ],
      });
      expect(await t.prisma.labOrderItem.count()).toBe(2);
      expect(await t.prisma.prescriptionItem.count()).toBe(0);
    });

    it('refuses a body it cannot keep, and does not repeat what was sent', async () => {
      const bodies = [
        { kind: 'prescription', items: [] },
        { kind: 'referral', items: PILLS.items },
        { kind: 'lab', items: PILLS.items },
        { kind: 'prescription', items: [{ ...PILLS.items[0], refills: '   ' }] },
        { kind: 'lab', items: Array.from({ length: 21 }, () => ({ test: 'Test panel A' })) },
      ];
      for (const body of bodies) {
        const response = await draft(w.as.physician, body).expect(400);
        expect(response.body.code).toBe('invalid-request');
        expect(JSON.stringify(response.body)).not.toContain('Test');
      }
      expect(await t.prisma.order.count()).toBe(0);
    });

    it('needs a visit that is still open', async () => {
      await w.completeVisit();
      const response = await draft(w.as.physician).expect(422);

      expect(response.type).toBe('application/problem+json');
      expect(response.body).toEqual({
        type: 'about:blank',
        title: 'This cannot be done',
        status: 422,
        code: 'visit-not-open',
        requestId: response.headers['x-request-id'],
      });
      expect(await t.prisma.order.count()).toBe(0);
    });

    it('answers 404 for a visit that is not there, or is another group’s', async () => {
      const theirs = await ordersWorld(t);
      for (const visitId of [randomUUID(), theirs.visit.id]) {
        const response = await draft(w.as.physician, PILLS, visitId).expect(404);
        expect(response.body.code).toBe('visit-not-found');
      }
      expect(await t.prisma.order.count()).toBe(0);
    });
  });

  describe('rewriting a draft', () => {
    it('replaces every line, and the kind with them', async () => {
      const order = await drafted();
      const { body } = await rewrite(w.as.physician, order.id, { version: 1, ...BLOOD }).expect(
        200,
      );

      expect(body).toMatchObject({ id: order.id, kind: 'lab', status: 'draft', version: 2 });
      expect(body.items).toHaveLength(2);
      // The nurse wrote it, whoever rewrote it since.
      expect(body.orderedBy).toBe(accountOf('nurse'));
      expect(await t.prisma.prescriptionItem.count()).toBe(0);
      expect(await audits('order:draft')).toMatchObject([
        { actorAccountId: accountOf('nurse') },
        { actorAccountId: accountOf('physician'), resourceId: order.id },
      ]);
    });

    it('refuses an old version and leaves the draft as it is', async () => {
      const order = await drafted();
      await rewrite(w.as.nurse, order.id, { version: 1, ...BLOOD }).expect(200);

      const stale = await rewrite(w.as.physician, order.id, { version: 1, ...PILLS }).expect(409);
      expect(stale.body.code).toBe('outdated-version');
      expect((await read(w.as.nurse, order.id)).body).toMatchObject({ kind: 'lab', version: 2 });
    });

    it('is over once the order is signed or cancelled', async () => {
      const signed = await drafted();
      await sign(w.as.physician, signed.id).expect(200);
      const cancelled = await drafted();
      await cancel(w.as.physician, cancelled.id).expect(200);

      for (const { id } of [signed, cancelled]) {
        const late = await rewrite(w.as.nurse, id, { version: 2, ...BLOOD }).expect(409);
        expect(late.body.code).toBe('invalid-transition');
        expect((await read(w.as.nurse, id)).body).toMatchObject({ kind: 'prescription' });
      }
    });
  });

  describe('signing', () => {
    it('puts the physician’s name to the draft and publishes order.signed once', async () => {
      const order = await drafted();
      const { body } = await sign(w.as.physician, order.id).expect(200);

      expect(body).toMatchObject({
        id: order.id,
        status: 'signed',
        orderedBy: accountOf('nurse'),
        signedBy: accountOf('physician'),
        signedAt: expect.any(String),
        items: order.items,
        version: 2,
      });
      expect(await events()).toMatchObject([
        {
          type: 'order.signed',
          clinicGroupId: w.group.id,
          payload: {
            orderId: order.id,
            visitId: w.visit.id,
            clinicId: w.north.id,
            patientId: w.patient.id,
            kind: 'prescription',
          },
        },
      ]);
      expect(await audits('order:sign')).toMatchObject([
        { resourceId: order.id, patientId: w.patient.id, clinicId: w.north.id },
      ]);
    });

    it('is not for nurses', async () => {
      const order = await drafted();
      await sign(w.as.nurse, order.id).expect(403);
      expect(await row(order.id)).toMatchObject({ status: 'draft', signedAt: null, version: 1 });
      expect(await events()).toEqual([]);
    });

    it('does not sign a draft that was rewritten since the physician read it', async () => {
      const order = await drafted();
      await rewrite(w.as.nurse, order.id, { version: 1, ...BLOOD }).expect(200);

      const unseen = await sign(w.as.physician, order.id, 1).expect(409);
      expect(unseen.body.code).toBe('outdated-version');
      expect(await row(order.id)).toMatchObject({ status: 'draft', signedAt: null });
      expect(await events()).toEqual([]);
    });

    it('happens once, also when two requests arrive together', async () => {
      const order = await drafted();
      const answers = await Promise.all([
        sign(w.as.physician, order.id),
        sign(w.as.physician, order.id),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);

      const again = await sign(w.as.physician, order.id, 2).expect(409);
      expect(again.body.code).toBe('invalid-transition');
      expect(await events()).toHaveLength(1);
      expect(await audits('order:sign')).toHaveLength(1);
    });

    it('still works after the visit is completed', async () => {
      const order = await drafted();
      await w.completeVisit();
      await sign(w.as.physician, order.id).expect(200);
    });
  });

  describe('cancelling', () => {
    it('keeps the draft on record, with who cancelled it and why', async () => {
      const order = await drafted();
      const { body } = await cancel(w.as.physician, order.id, 1, ' Written twice ').expect(200);

      expect(body).toMatchObject({
        status: 'cancelled',
        cancelledBy: accountOf('physician'),
        cancelledAt: expect.any(String),
        cancelledReason: 'Written twice',
        signedBy: null,
        items: order.items,
        version: 2,
      });
      expect(await audits('order:cancel')).toMatchObject([
        { resourceId: order.id, patientId: w.patient.id, clinicId: w.north.id },
      ]);
      expect(await events()).toEqual([]);
    });

    it('needs a reason, a current version and a physician', async () => {
      const order = await drafted();
      const silent = await cancel(w.as.physician, order.id, 1, '  ').expect(400);
      expect(silent.body.code).toBe('invalid-request');
      const stale = await cancel(w.as.physician, order.id, 4).expect(409);
      expect(stale.body.code).toBe('outdated-version');
      await cancel(w.as.nurse, order.id).expect(403);
      expect(await row(order.id)).toMatchObject({ status: 'draft', cancelledAt: null });
    });

    it('is for drafts only, and final', async () => {
      const signed = await drafted();
      await sign(w.as.physician, signed.id).expect(200);
      const late = await cancel(w.as.physician, signed.id, 2).expect(409);
      expect(late.body.code).toBe('invalid-transition');
      expect(await row(signed.id)).toMatchObject({ status: 'signed', cancelledAt: null });

      const cancelled = await drafted();
      await cancel(w.as.physician, cancelled.id).expect(200);
      for (const change of [sign, cancel]) {
        const after = await change(w.as.physician, cancelled.id, 2).expect(409);
        expect(after.body.code).toBe('invalid-transition');
      }
      expect(await events()).toHaveLength(1);
    });
  });

  describe('reading', () => {
    it('shows one order and records who read it', async () => {
      const order = await drafted(BLOOD);
      const { body } = await read(w.as.physician, order.id).expect(200);

      expect(body).toEqual(order);
      expect(await audits('order:read')).toMatchObject([
        {
          resourceType: 'order',
          resourceId: order.id,
          patientId: w.patient.id,
          clinicId: w.north.id,
          actorAccountId: accountOf('physician'),
        },
      ]);
    });

    it('answers 404 for an order that is not there, or is another group’s', async () => {
      const theirs = await ordersWorld(t);
      const foreign = await t.make.order(theirs.visit, theirs.staff.nurse.account);
      for (const id of [randomUUID(), foreign.id]) {
        const calls = [
          read(w.as.physician, id),
          rewrite(w.as.physician, id, { version: 1, ...BLOOD }),
          sign(w.as.physician, id),
          cancel(w.as.physician, id),
        ];
        for (const response of await Promise.all(calls)) {
          expect(response.status).toBe(404);
          expect(response.body.code).toBe('order-not-found');
        }
      }
      expect(await row(foreign.id)).toMatchObject({ status: 'draft', version: 1 });
    });

    it('lists a patient’s orders newest first, page by page, in every status', async () => {
      const first = await drafted();
      const second = await drafted(BLOOD);
      const third = await drafted();
      await sign(w.as.physician, second.id).expect(200);
      await cancel(w.as.physician, first.id).expect(200);
      // Somebody else's order, which is on no page.
      const other = await ordersWorld(t);
      await t.make.order(other.visit, other.staff.nurse.account);

      const { body: page } = await list(w.as.nurse, '?limit=2').expect(200);
      expect(page.items).toMatchObject([
        { id: third.id, status: 'draft' },
        { id: second.id, status: 'signed', kind: 'lab', items: second.items },
      ]);
      const { body: rest } = await list(w.as.nurse, `?limit=2&cursor=${page.nextCursor}`).expect(
        200,
      );
      expect(rest).toMatchObject({ items: [{ id: first.id, status: 'cancelled' }] });
      expect(rest.nextCursor).toBeNull();

      // One entry for each page, with the orders it showed.
      expect(await audits('order:read')).toMatchObject([
        { patientId: w.patient.id, resourceIds: [third.id, second.id] },
        { patientId: w.patient.id, resourceIds: [first.id] },
      ]);
    });

    it('refuses a cursor it did not hand out', async () => {
      const response = await list(w.as.nurse, '?cursor=bm90IGEgY3Vyc29y').expect(400);
      expect(response.body.code).toBe('invalid-cursor');
    });
  });

  describe('an order at another clinic of the group', () => {
    it('is read where the patient is registered, and changed only where it was written', async () => {
      const order = await drafted();
      const elsewhere = await w.southPhysician({ registered: true });

      await read(elsewhere, order.id).expect(200);
      expect((await list(elsewhere).expect(200)).body.items).toHaveLength(1);
      expect(await audits('order:read')).toMatchObject([
        { clinicId: w.south.id },
        { clinicId: w.south.id },
      ]);

      const changes = [
        () => draft(elsewhere),
        () => rewrite(elsewhere, order.id, { version: 1, ...BLOOD }),
        () => sign(elsewhere, order.id),
        () => cancel(elsewhere, order.id),
      ];
      for (const change of changes) {
        const response = await change().expect(403);
        expect(response.body.code).toBe('forbidden');
      }
      // Each refusal names the patient and the clinic of the order.
      for (const permission of ['order:draft', 'order:sign', 'order:cancel']) {
        const denied = await audits(permission, 'denied');
        expect(denied.length).toBe(permission === 'order:draft' ? 2 : 1);
        for (const entry of denied) {
          expect(entry).toMatchObject({ patientId: w.patient.id, clinicId: w.north.id });
        }
      }
      expect(await t.prisma.order.count()).toBe(1);
      expect(await row(order.id)).toMatchObject({ status: 'draft', version: 1 });
      expect(await events()).toEqual([]);
    });

    it('is out of reach when the patient is not registered there', async () => {
      const order = await drafted();
      const elsewhere = await w.southPhysician();

      await read(elsewhere, order.id).expect(403);
      await list(elsewhere).expect(403);
      await sign(elsewhere, order.id).expect(403);
      expect(await audits('order:read', 'denied')).toMatchObject([
        { resourceType: 'patient', patientId: w.patient.id },
        { resourceType: 'patient', patientId: w.patient.id },
      ]);
      expect(await row(order.id)).toMatchObject({ status: 'draft', version: 1 });
    });
  });
});
