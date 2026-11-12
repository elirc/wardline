import { RequestMethod, VERSION_NEUTRAL } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA, VERSION_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { POLICY, ROLES, type Permission, type Role } from '@wardline/permissions';
import { ROUTE_ACCESS, type RouteAccess } from '../../src/platform/access';
import { startApp, type TenantContext, type TestApp } from '../app';

type Access = 'public' | 'signed-in' | Permission;

/**
 * Every route of the API, and who may call it. A pull request that adds a route adds its row
 * here, with the permission that docs/permissions-matrix.md gives the action. Take it from
 * that page and not from the controller: if the two differ, one of them is wrong, and this is
 * where it shows. The tests below compare this table with the routes the server really has
 * and with what the controllers declare, and then call each route as every role.
 */
const ROUTES: Record<string, Access> = {
  'GET /health/live': 'public',
  'GET /health/ready': 'public',

  // The session routes read the cookie themselves, because half a sign-in is a state of its own.
  'POST /api/v1/session': 'public',
  'POST /api/v1/session/mfa': 'public',
  'GET /api/v1/session': 'public',
  'DELETE /api/v1/session': 'public',
  'POST /api/v1/password-resets': 'public',
  'POST /api/v1/password-resets/:token': 'public',

  'POST /api/v1/patients/search': 'patient:search',
  'POST /api/v1/patients': 'patient:create',
  'GET /api/v1/patients/:id': 'patient:read',
  'PATCH /api/v1/patients/:id/identity': 'patient:update',
  'PATCH /api/v1/patients/:id/demographics': 'patient.demographics:update',
  'PUT /api/v1/patients/:id/contacts/phone': 'patient.contact:update',
  'PUT /api/v1/patients/:id/contacts/email': 'patient.contact:update',
  'PUT /api/v1/patients/:id/contacts/address': 'patient.contact:update',
  'PUT /api/v1/patients/:id/contacts/emergency': 'patient.contact:update',
  'DELETE /api/v1/patients/:id/contacts/:kind': 'patient.contact:update',
  'POST /api/v1/patients/:id/insurance': 'patient.insurance:update',
  'PATCH /api/v1/patients/:id/insurance/:policyId': 'patient.insurance:update',
  'DELETE /api/v1/patients/:id/insurance/:policyId': 'patient.insurance:update',
  'GET /api/v1/patients/:id/history': 'patient.history:read',
  'GET /api/v1/patients/:id/consents': 'consent:read',
  'POST /api/v1/patients/:id/consents': 'consent:record',
  'GET /api/v1/payers': 'patient.insurance:read',

  'GET /api/v1/clinics': 'clinic:read',
  'GET /api/v1/clinics/:id': 'clinic:read',
  'PATCH /api/v1/clinics/:id': 'clinic:update',
  'GET /api/v1/staff': 'staff:read',
  'POST /api/v1/staff': 'staff:manage',
  'PUT /api/v1/staff/:id/assignments': 'staff:manage',
  'POST /api/v1/staff/:id/leave': 'staff:manage',

  'GET /api/v1/appointment-types': 'availability:read',
  'POST /api/v1/appointment-types': 'appointment-type:manage',
  'PATCH /api/v1/appointment-types/:id': 'appointment-type:manage',
  'DELETE /api/v1/appointment-types/:id': 'appointment-type:manage',
  'GET /api/v1/providers': 'availability:read',
  'POST /api/v1/providers': 'provider:manage',
  'GET /api/v1/providers/:id/availability': 'availability:read',
  'PUT /api/v1/providers/:id/availability': 'availability:update',
  'POST /api/v1/providers/:id/exceptions': 'availability:update',
  'DELETE /api/v1/providers/:id/exceptions/:exceptionId': 'availability:update',
  'GET /api/v1/slots': 'availability:read',

  'GET /api/v1/appointments': 'appointment:read',
  'GET /api/v1/appointments/:id': 'appointment:read',
  'GET /api/v1/patients/:id/appointments': 'appointment:read',
  'POST /api/v1/appointments': 'appointment:book',
  'POST /api/v1/appointments/:id/reschedule': 'appointment:reschedule',
  'POST /api/v1/appointments/:id/cancel': 'appointment:cancel',
  // The matrix has no row of its own for these two. Its notes on scheduling give each a permission.
  'POST /api/v1/appointments/:id/confirm': 'appointment:book',
  'POST /api/v1/appointments/:id/no-show': 'appointment:check-in',
  'POST /api/v1/appointments/:id/check-in': 'appointment:check-in',

  'POST /api/v1/visits': 'visit:open',
  'GET /api/v1/visits/:id': 'visit:read',
  'POST /api/v1/visits/:id/complete': 'visit:complete',
  'GET /api/v1/patients/:id/visits': 'visit:read',
  // Whoever may read an appointment may ask whether it has a visit (see "Visits and notes").
  'GET /api/v1/appointments/:id/visit': 'appointment:read',

  'GET /api/v1/claims': 'claim:read',
  'GET /api/v1/claims/:id': 'claim:read',
  'POST /api/v1/claims/:id/submit': 'claim:submit',
  // The matrix has no row for correcting or voiding. Its notes on billing give them these.
  'POST /api/v1/claims/:id/correct': 'claim:submit',
  'PATCH /api/v1/charges/:id': 'charge:update',
  'POST /api/v1/charges/:id/void': 'charge:update',
};

const GROUP = '0197a5b0-0000-7000-8000-0000000000a1';
const CLINIC = '0197a5b0-0000-7000-8000-0000000000a2';
const NOBODY = '0197a5b0-0000-7000-8000-0000000000a3';

const sorted = (items: Iterable<string>) => [...items].sort();
const join = (...parts: string[]) =>
  `/${parts
    .flatMap((part) => part.split('/'))
    .filter(Boolean)
    .join('/')}`;

/** What Express was told to serve, which is what a caller can reach. */
function servedRoutes(t: TestApp): string[] {
  interface Layer {
    route?: { path: string; methods: Record<string, boolean> };
  }
  const express = t.app.getHttpAdapter().getInstance() as {
    router?: { stack: Layer[] };
    _router?: { stack: Layer[] };
  };
  const layers = (express.router ?? express._router)?.stack ?? [];
  // Nest mounts each middleware as a route that answers every method. Those are not routes of
  // ours. A controller method with @All would be left out here as well, and the test of the
  // declarations below would still report it.
  const handlers = layers.filter(({ route }) => route && Object.keys(route.methods).length === 1);
  return handlers.flatMap(({ route }) =>
    route
      ? Object.keys(route.methods)
          .filter((method) => route.methods[method])
          .map((method) => `${method.toUpperCase()} ${route.path}`)
      : [],
  );
}

/** What each controller method says about itself with `@Public`, `@SignedIn` or a permission. */
function declaredRoutes(t: TestApp): Record<string, Access | 'nothing'> {
  const reflector = t.app.get(Reflector);
  const scanner = t.app.get(MetadataScanner);
  const declared: Record<string, Access | 'nothing'> = {};
  for (const { instance, metatype } of t.app.get(DiscoveryService).getControllers()) {
    const prototype = Object.getPrototypeOf(instance);
    const neutral = Reflect.getMetadata(VERSION_METADATA, metatype!) === VERSION_NEUTRAL;
    const controller = String(Reflect.getMetadata(PATH_METADATA, metatype!) ?? '');
    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = prototype[name];
      if (!Reflect.hasMetadata(PATH_METADATA, handler)) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
      const path = join(
        neutral ? '' : 'api/v1',
        controller,
        String(Reflect.getMetadata(PATH_METADATA, handler)),
      );
      const access = reflector.getAllAndOverride<RouteAccess | undefined>(ROUTE_ACCESS, [
        handler,
        metatype!,
      ]);
      declared[`${method} ${path}`] =
        access?.type === 'permission' ? access.permission : (access?.type ?? 'nothing');
    }
  }
  return declared;
}

function contextOf(role: Role, requestId: string): TenantContext {
  const accountId = NOBODY;
  if (role === 'patient') {
    return {
      clinicGroupId: GROUP,
      requestId,
      actor: { kind: 'patient', accountId, patientId: NOBODY },
    };
  }
  if (role === 'system_admin') {
    return { clinicGroupId: GROUP, requestId, actor: { kind: 'operator', accountId } };
  }
  return {
    clinicGroupId: GROUP,
    requestId,
    actor: {
      kind: 'staff',
      accountId,
      staffMemberId: NOBODY,
      displayName: 'Test Person',
      clinicRoles: [{ clinicId: CLINIC, role }],
    },
  };
}

describe('the routes of the API', () => {
  let t: TestApp;
  let caller: TenantContext | null = null;
  let calls = 0;

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
    await t.reset();
  });
  afterAll(() => t.stop());

  /** Calls the route with nothing useful in it. Only the answer to "may you?" matters here. */
  async function call(route: string, role: Role | null) {
    const [method = '', path = ''] = route.split(' ');
    const requestId = `matrix-${(calls += 1)}`;
    caller = role ? contextOf(role, requestId) : null;
    const url = path.replace(/:\w+/g, NOBODY);
    const verb = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
    const request = t.http()[verb](url);
    const response = await (verb === 'get' ? request : request.send({}));
    // The guard writes this when it turns somebody away. A service that refuses a row does not.
    const turnedAway = await t.prisma.auditEvent.findMany({
      where: { requestId, resourceType: 'route', outcome: 'denied' },
    });
    return { status: response.status, turnedAway };
  }

  it('are all in the table, and the table lists nothing that is gone', () => {
    const served = new Set(servedRoutes(t));
    const unlisted = sorted(served).filter((route) => !(route in ROUTES));
    const gone = Object.keys(ROUTES).filter((route) => !served.has(route));
    const problems = [
      ...unlisted.map((route) => `'${route}' is served, and ROUTES has no row for it.`),
      ...gone.map((route) => `'${route}' has a row in ROUTES, and is no longer served.`),
    ];
    if (problems.length > 0) {
      throw new Error(
        `${problems.join('\n')}\n\nROUTES in apps/api/test/permissions/routes.spec.ts lists ` +
          'every route with the permission that docs/permissions-matrix.md gives it. ' +
          'A pull request that adds, renames or removes a route changes its row too.',
      );
    }
  });

  it('declare the access that the table gives them', () => {
    expect(declaredRoutes(t)).toEqual(ROUTES);
  });

  describe.each(Object.entries(ROUTES))('%s, which needs %s', (route, access) => {
    if (access === 'public') {
      it('answers somebody who is not signed in', async () => {
        const { status, turnedAway } = await call(route, null);

        expect(status).not.toBe(403);
        expect(turnedAway).toEqual([]);
      });
      return;
    }

    it('asks somebody who is not signed in to sign in', async () => {
      expect(await call(route, null)).toEqual({ status: 401, turnedAway: [] });
    });

    it.each(ROLES)('gives %s the answer of the matrix', async (role) => {
      const allowed = access === 'signed-in' || POLICY[access].reach[role] !== 'none';
      const { status, turnedAway } = await call(route, role);

      if (allowed) {
        // Past the guard. The made-up IDs and the empty body then get a 400, 404 or 403.
        expect(turnedAway).toEqual([]);
        expect(status).not.toBe(401);
        expect(status).toBeLessThan(500);
      } else {
        expect(status).toBe(403);
        expect(turnedAway).toMatchObject([{ action: access, actorAccountId: NOBODY }]);
      }
    });
  });
});
