import { RequestMethod, type Type } from '@nestjs/common';
import { MetadataScanner } from '@nestjs/core';
import { POLICY, ROLES, type Permission, type Role } from '@wardline/permissions';
import type { Response } from 'supertest';
import { OrdersModule } from '../../src/modules/orders';
import { startApp, type TenantContext, type TestApp } from '../app';
import { BLOOD, ORDERS, ordersWorld, PILLS, type OrdersWorld } from './world';

interface Fixture {
  w: OrdersWorld;
  /** A draft that the nurse wrote during Nora's visit. */
  orderId: string;
}

interface Route {
  name: string;
  permission: Permission;
  /** The status when the role is allowed. */
  status: number;
  call(http: ReturnType<TestApp['http']>, fixture: Fixture): PromiseLike<Response>;
}

/** Every route of Orders, with the permission that docs/permissions-matrix.md gives it. */
const ROUTES: Route[] = [
  {
    name: 'POST /visits/:id/orders',
    permission: 'order:draft',
    status: 201,
    call: (http, { w }) => http.post(`/api/v1/visits/${w.visit.id}/orders`).send(PILLS),
  },
  {
    name: 'PATCH /orders/:id',
    permission: 'order:draft',
    status: 200,
    call: (http, { orderId }) => http.patch(`${ORDERS}/${orderId}`).send({ version: 1, ...BLOOD }),
  },
  {
    name: 'POST /orders/:id/sign',
    permission: 'order:sign',
    status: 200,
    call: (http, { orderId }) => http.post(`${ORDERS}/${orderId}/sign`).send({ version: 1 }),
  },
  {
    name: 'POST /orders/:id/cancel',
    permission: 'order:cancel',
    status: 200,
    call: (http, { orderId }) =>
      http.post(`${ORDERS}/${orderId}/cancel`).send({ version: 1, reason: 'Written twice' }),
  },
  {
    name: 'GET /orders/:id',
    permission: 'order:read',
    status: 200,
    call: (http, { orderId }) => http.get(`${ORDERS}/${orderId}`),
  },
  {
    name: 'GET /patients/:id/orders',
    permission: 'order:read',
    status: 200,
    call: (http, { w }) => http.get(`/api/v1/patients/${w.patient.id}/orders`),
  },
];

const CASES = ROUTES.flatMap((route) => ROLES.map((role) => [route.name, role, route] as const));

describe('order routes and the permissions matrix', () => {
  let t: TestApp;
  let caller: TenantContext | null = null;

  async function fixture(): Promise<Fixture> {
    const w = await ordersWorld(t);
    const order = await t.make.order(w.visit, w.staff.nurse.account);
    return { w, orderId: order.id };
  }

  /** What the tables hold, to show that a refused request changed nothing. */
  const contents = async () => ({
    orders: await t.prisma.order.findMany({ orderBy: { id: 'asc' } }),
    prescriptionLines: await t.prisma.prescriptionItem.findMany({ orderBy: { id: 'asc' } }),
    labLines: await t.prisma.labOrderItem.count(),
    events: await t.prisma.outboxEvent.count(),
  });

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(() => t.reset());

  it('are all in this test', () => {
    const scanner = t.app.get(MetadataScanner);
    const controllers = Reflect.getMetadata('controllers', OrdersModule) as Type[];
    const served = controllers.flatMap((controller) => {
      const base = Reflect.getMetadata('path', controller) as string;
      return scanner
        .getAllMethodNames(controller.prototype)
        .map((name) => controller.prototype[name] as object)
        .filter((handler) => Reflect.hasMetadata('path', handler))
        .map((handler) => {
          const method = RequestMethod[Reflect.getMetadata('method', handler) as number];
          const path = (Reflect.getMetadata('path', handler) as string).replace(/^\/$/, '');
          return `${method} /${[base, path].filter(Boolean).join('/')}`;
        });
    });
    expect(served.sort()).toEqual(ROUTES.map((route) => route.name).sort());
  });

  it.each(CASES)('%s as %s', async (_name, role: Role, route) => {
    const made = await fixture();
    const before = await contents();
    caller = made.w.as[role];
    const response = await route.call(t.http(), made);

    if (POLICY[route.permission].reach[role] !== 'none') {
      expect(response.status).toBe(route.status);
    } else {
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('forbidden');
      expect(await contents()).toEqual(before);
    }
  });

  it.each(CASES)('%s as %s from another clinic group', async (_name, role: Role, route) => {
    const made = await fixture();
    const theirs = await ordersWorld(t);
    const before = await contents();
    caller = theirs.as[role];
    const response = await route.call(t.http(), made);

    // Whoever holds the permission in their own group learns only that nothing is there.
    expect(response.status).toBe(POLICY[route.permission].reach[role] !== 'none' ? 404 : 403);
    expect(await contents()).toEqual(before);
  });
});
