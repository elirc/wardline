import { RequestMethod, type Type } from '@nestjs/common';
import { MetadataScanner } from '@nestjs/core';
import { POLICY, ROLES, type Permission, type Role } from '@wardline/permissions';
import type { Response } from 'supertest';
import { SchedulingModule } from '../../src/modules/scheduling';
import { startApp, type TenantContext, type TestApp } from '../app';
import { block, clinicGroup, type World } from './world';

interface Fixture {
  w: World;
  typeId: string;
  exceptionId: string;
}

interface Route {
  name: string;
  permission: Permission;
  /** The status when the role is allowed. */
  status: number;
  call(http: ReturnType<TestApp['http']>, fixture: Fixture): PromiseLike<Response>;
}

const TOMORROW = () => new Date(Date.now() + 86_400_000).toISOString();
const NEXT_WEEK = () => new Date(Date.now() + 7 * 86_400_000).toISOString();

/**
 * Every scheduling route, with the permission it needs. The provider in each call is the
 * physician who is asking, so that "own" in the matrix is an answer of yes.
 */
const ROUTES: Route[] = [
  {
    name: 'GET /slots',
    permission: 'availability:read',
    status: 200,
    call: (http, { w, typeId }) =>
      http.get(
        `/api/v1/slots?clinicId=${w.north.id}&typeId=${typeId}&from=2030-01-07&to=2030-01-08`,
      ),
  },
  {
    name: 'GET /providers',
    permission: 'availability:read',
    status: 200,
    call: (http, { w }) => http.get(`/api/v1/providers?clinicId=${w.north.id}`),
  },
  {
    name: 'POST /providers',
    permission: 'provider:manage',
    status: 201,
    call: (http, { w }) =>
      http.post('/api/v1/providers').send({ staffMemberId: w.staff.nurse.staffMember.id }),
  },
  {
    name: 'GET /providers/:id/availability',
    permission: 'availability:read',
    status: 200,
    call: (http, { w }) => http.get(`/api/v1/providers/${w.provider.id}/availability`),
  },
  {
    name: 'PUT /providers/:id/availability',
    permission: 'availability:update',
    status: 200,
    call: (http, { w }) =>
      http
        .put(`/api/v1/providers/${w.provider.id}/availability`)
        .send({ version: 1, clinicId: w.north.id, weekday: 3, blocks: [block('09:00', '12:00')] }),
  },
  {
    name: 'POST /providers/:id/exceptions',
    permission: 'availability:update',
    status: 201,
    call: (http, { w }) =>
      http
        .post(`/api/v1/providers/${w.provider.id}/exceptions`)
        .send({ clinicId: w.north.id, startsAt: TOMORROW(), endsAt: NEXT_WEEK(), reason: 'Leave' }),
  },
  {
    name: 'DELETE /providers/:id/exceptions/:exceptionId',
    permission: 'availability:update',
    status: 204,
    call: (http, { w, exceptionId }) =>
      http.delete(`/api/v1/providers/${w.provider.id}/exceptions/${exceptionId}`),
  },
  {
    name: 'GET /appointment-types',
    permission: 'availability:read',
    status: 200,
    call: (http) => http.get('/api/v1/appointment-types'),
  },
  {
    name: 'POST /appointment-types',
    permission: 'appointment-type:manage',
    status: 201,
    call: (http) => http.post('/api/v1/appointment-types').send({ name: 'New', minutes: 15 }),
  },
  {
    name: 'PATCH /appointment-types/:id',
    permission: 'appointment-type:manage',
    status: 200,
    call: (http, { typeId }) =>
      http.patch(`/api/v1/appointment-types/${typeId}`).send({ version: 1, minutes: 45 }),
  },
  {
    name: 'DELETE /appointment-types/:id',
    permission: 'appointment-type:manage',
    status: 204,
    call: (http, { typeId }) => http.delete(`/api/v1/appointment-types/${typeId}`),
  },
];

const CASES = ROUTES.flatMap((route) => ROLES.map((role) => [route.name, role, route] as const));

describe('scheduling routes and the permissions matrix', () => {
  let t: TestApp;
  let caller: TenantContext | null = null;

  async function fixture(): Promise<Fixture> {
    const w = await clinicGroup(t.make);
    // Patients can book it themselves, so that they may search for its slots.
    const type = await t.make.appointmentType(w.group, { patientBookable: true });
    const exception = await t.prisma.availabilityException.create({
      data: {
        clinicGroupId: w.group.id,
        providerId: w.provider.id,
        clinicId: w.north.id,
        startsAt: new Date(TOMORROW()),
        endsAt: new Date(NEXT_WEEK()),
        reason: 'Conference',
      },
    });
    return { w, typeId: type.id, exceptionId: exception.id };
  }

  /** What the tables hold, to show that a refused request changed nothing. */
  const contents = async () => ({
    providers: await t.prisma.provider.count(),
    versions: (await t.prisma.provider.findMany({ orderBy: { id: 'asc' } })).map((p) => p.version),
    blocks: await t.prisma.providerAvailability.count(),
    exceptions: await t.prisma.availabilityException.count({ where: { deletedAt: null } }),
    types: await t.prisma.appointmentType.findMany({ orderBy: { id: 'asc' } }),
  });

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(() => t.reset());

  it('are all in this test', () => {
    const scanner = t.app.get(MetadataScanner);
    const controllers = Reflect.getMetadata('controllers', SchedulingModule) as Type[];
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
    const theirs = await clinicGroup(t.make);
    const before = await contents();
    caller = theirs.as[role];
    const response = await route.call(t.http(), made);

    // Lists of their own group's rows may answer. Nothing may show or change this group's.
    const listsOwnRows = route.name === 'GET /appointment-types';
    const createsOwnRow = route.name === 'POST /appointment-types';
    const allowed = POLICY[route.permission].reach[role] !== 'none';
    if (allowed && listsOwnRows) {
      expect(response.body).toEqual({ items: [] });
    } else if (allowed && createsOwnRow) {
      expect(response.status).toBe(201);
      const row = await t.prisma.appointmentType.findUniqueOrThrow({
        where: { id: response.body.id },
      });
      expect(row.clinicGroupId).toBe(theirs.group.id);
      await t.prisma.appointmentType.delete({ where: { id: row.id } });
    } else {
      expect([403, 404]).toContain(response.status);
    }
    expect(await contents()).toEqual(before);
  });
});
