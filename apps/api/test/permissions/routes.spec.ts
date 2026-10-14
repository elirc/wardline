import { RequestMethod, VERSION_NEUTRAL } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA, VERSION_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import {
  POLICY,
  ROLES,
  SERVICE_CLIENT_PERMISSIONS,
  STAFF_ROLES,
  type Permission,
  type Role,
} from '@wardline/permissions';
import { ROUTE_ACCESS, type RouteAccess } from '../../src/platform/access';
import { startApp, type TenantContext, type TestApp } from '../app';

// What this file checks, for every route of the API: who gets in, and how far they reach.
//
// - Who gets in: each role, a staff member without a role and a service client call the route,
//   and the guard lets in exactly those that docs/permissions-matrix.md lets in.
// - How far they reach: on a route that takes an ID, each role that gets in asks for a row at
//   its own clinic, at another clinic of the group and in another clinic group, and gets the
//   answer that its cell of the matrix gives.
//
// What it does not check: what the answer shows. Which field groups a role sees in a body, and
// every rule that is not in a cell of the matrix (break-glass, sharing consent, "nobody changes
// their own roles"), belong to the tests of each domain. A public route gets no check here
// beyond being listed as public: whatever protects it, such as the signature of a webhook,
// needs a test of its own.

type Access = 'public' | 'signed-in' | Permission;

/**
 * Every route of the API, and who may call it. One row on each line, in alphabetical order, so
 * that two pull requests that add routes do not meet on the same line.
 *
 * A pull request that adds a route adds its row here, with the permission that
 * docs/permissions-matrix.md gives the action. Take it from that page and not from the
 * controller: if the two differ, one of them is wrong, and this is where it shows.
 *
 * A route that takes an ID and needs a permission also names the kind of row the ID is for, as
 * `[permission, kind]`. The kinds are in `ROWS` below. If the route refuses an empty request,
 * `REQUESTS` says what to send.
 *
 * The session routes are public because they read the cookie themselves: half a sign-in is a
 * state of its own.
 */
const ROUTES: Record<string, Access | readonly [Permission, Kind]> = {
  'DELETE /api/v1/appointment-types/:id': ['appointment-type:manage', 'appointmentType'],
  'DELETE /api/v1/patients/:id/contacts/:kind': ['patient.contact:update', 'phone'],
  'DELETE /api/v1/patients/:id/insurance/:policyId': ['patient.insurance:update', 'policy'],
  'DELETE /api/v1/providers/:id/exceptions/:exceptionId': ['availability:update', 'exception'],
  'DELETE /api/v1/session': 'public',
  'GET /api/v1/appointment-types': 'availability:read',
  'GET /api/v1/clinics': 'clinic:read',
  'GET /api/v1/clinics/:id': ['clinic:read', 'clinic'],
  'GET /api/v1/patients/:id': ['patient:read', 'patient'],
  'GET /api/v1/patients/:id/consents': ['consent:read', 'patient'],
  'GET /api/v1/patients/:id/history': ['patient.history:read', 'patient'],
  'GET /api/v1/payers': 'patient.insurance:read',
  'GET /api/v1/providers': 'availability:read',
  'GET /api/v1/providers/:id/availability': ['availability:read', 'provider'],
  'GET /api/v1/session': 'public',
  'GET /api/v1/slots': 'availability:read',
  'GET /api/v1/staff': 'staff:read',
  'GET /health/live': 'public',
  'GET /health/ready': 'public',
  'PATCH /api/v1/appointment-types/:id': ['appointment-type:manage', 'appointmentType'],
  'PATCH /api/v1/clinics/:id': ['clinic:update', 'clinic'],
  'PATCH /api/v1/patients/:id/demographics': ['patient.demographics:update', 'patient'],
  'PATCH /api/v1/patients/:id/identity': ['patient:update', 'patient'],
  'PATCH /api/v1/patients/:id/insurance/:policyId': ['patient.insurance:update', 'policy'],
  'POST /api/v1/appointment-types': 'appointment-type:manage',
  'POST /api/v1/password-resets': 'public',
  'POST /api/v1/password-resets/:token': 'public',
  'POST /api/v1/patients': 'patient:create',
  'POST /api/v1/patients/:id/consents': ['consent:record', 'patient'],
  'POST /api/v1/patients/:id/insurance': ['patient.insurance:update', 'patient'],
  'POST /api/v1/patients/search': 'patient:search',
  'POST /api/v1/providers': 'provider:manage',
  'POST /api/v1/providers/:id/exceptions': ['availability:update', 'provider'],
  'POST /api/v1/session': 'public',
  'POST /api/v1/session/mfa': 'public',
  'POST /api/v1/staff': 'staff:manage',
  'POST /api/v1/staff/:id/leave': ['staff:manage', 'staff'],
  'PUT /api/v1/patients/:id/contacts/address': ['patient.contact:update', 'patient'],
  'PUT /api/v1/patients/:id/contacts/email': ['patient.contact:update', 'patient'],
  'PUT /api/v1/patients/:id/contacts/emergency': ['patient.contact:update', 'patient'],
  'PUT /api/v1/patients/:id/contacts/phone': ['patient.contact:update', 'patient'],
  'PUT /api/v1/providers/:id/availability': ['availability:update', 'provider'],
  'PUT /api/v1/staff/:id/assignments': ['staff:manage', 'staff'],
};

/** A row that a route is asked for, made for one case of the reach test. */
interface Row {
  /** A value for each `:name` in the paths that use this kind. */
  params: Record<string, string>;
  /** The row's version, for a route that wants the one the caller last read. */
  version?: number;
  /** Whose row this is, for a cell of the matrix that says `own`. */
  owner?: { patientId: string } | { accountId: string; staffMemberId: string };
}

/** Where a row is made. */
interface Site {
  group: { id: string };
  clinic: { id: string };
}

type Maker = (t: TestApp, site: Site) => Promise<Row>;

const PHONE = '+1 202 555 0143';
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

const appointmentType: Maker = async (t, { group }) => {
  const type = await t.make.appointmentType(group);
  return { params: { id: type.id }, version: type.version };
};

/** The clinic of the site itself. */
const clinic: Maker = async (t, site) => {
  const { id, version } = await t.prisma.clinic.findUniqueOrThrow({
    where: { id: site.clinic.id },
  });
  return { params: { id }, version };
};

const patient: Maker = async (t, site) => {
  const { id, version } = await t.make.patient(site.group, [site.clinic]);
  return { params: { id }, version, owner: { patientId: id } };
};

/** A patient who has a phone number on record, which the route takes away. */
const phone: Maker = async (t, site) => {
  const row = await patient(t, site);
  await t.prisma.patientContact.create({
    data: { clinicGroupId: site.group.id, patientId: row.params.id!, kind: 'phone', phone: PHONE },
  });
  return { ...row, params: { ...row.params, kind: 'phone' } };
};

const policy: Maker = async (t, site) => {
  const person = await t.make.patient(site.group, [site.clinic]);
  const { id } = await t.make.policy(person, await t.make.payer(site.group));
  return { params: { id: person.id, policyId: id }, version: person.version };
};

/** A physician of the clinic who can be booked. The physician is the owner. */
const provider: Maker = async (t, site) => {
  const roles = [{ clinic: site.clinic, role: 'physician' as const }];
  const { account, staffMember } = await t.make.staff(site.group, roles);
  const { id, version } = await t.make.provider(staffMember);
  const owner = { accountId: account.id, staffMemberId: staffMember.id };
  return { params: { id }, version, owner };
};

/** A provider who is away from the clinic for a day. */
const exception: Maker = async (t, site) => {
  const row = await provider(t, site);
  const { id } = await t.prisma.availabilityException.create({
    data: {
      clinicGroupId: site.group.id,
      providerId: row.params.id!,
      clinicId: site.clinic.id,
      startsAt: inDays(1),
      endsAt: inDays(2),
      reason: 'Training day',
    },
  });
  return { ...row, params: { ...row.params, exceptionId: id } };
};

/** Somebody at the front desk of the clinic, and nowhere else. */
const staff: Maker = async (t, site) => {
  const roles = [{ clinic: site.clinic, role: 'front_desk' as const }];
  const { staffMember } = await t.make.staff(site.group, roles);
  return { params: { id: staffMember.id } };
};

/**
 * The kinds of row that a route can be asked for, and how to make one at a clinic. A new kind
 * is a function that makes the row in the group and at the clinic it is given, and answers
 * with a value for each `:name` of the path.
 */
const ROWS = { appointmentType, clinic, exception, patient, phone, policy, provider, staff };
type Kind = keyof typeof ROWS;

/**
 * Kinds that are one list for the whole clinic group, with no clinic of their own. The matrix
 * says so in words under the table: an admin of any clinic can change the appointment types.
 */
const GROUP_WIDE: readonly Kind[] = ['appointmentType'];

/** The row, and the clinic the caller names where a route wants one next to the ID. */
type Asked = Row & { clinic: string };
type Ask = (row: Asked, w: World) => { body?: object; query?: Record<string, string | number> };

/**
 * What to send to a route that takes an ID, so that the request is a good one and only the
 * reach decides the answer. A route that is not here gets no query and an empty body.
 */
const REQUESTS: Record<string, Ask> = {
  'DELETE /api/v1/patients/:id/contacts/:kind': ({ version }) => ({ query: { version: version! } }),
  'DELETE /api/v1/patients/:id/insurance/:policyId': ({ version }) => ({
    query: { version: version! },
  }),
  'GET /api/v1/providers/:id/availability': ({ clinic }) => ({ query: { clinicId: clinic } }),
  'PATCH /api/v1/appointment-types/:id': ({ version }) => ({ body: { version, minutes: 25 } }),
  'PATCH /api/v1/clinics/:id': ({ version }) => ({ body: { version, phone: '555-0100' } }),
  'PATCH /api/v1/patients/:id/demographics': ({ version }) => ({
    body: { version, language: 'es' },
  }),
  'PATCH /api/v1/patients/:id/identity': ({ version }) => ({
    body: { version, preferredName: 'Eddie' },
  }),
  'PATCH /api/v1/patients/:id/insurance/:policyId': ({ version }) => ({
    body: { version, memberNumber: 'M-2' },
  }),
  'POST /api/v1/patients/:id/consents': () => ({ body: { kind: 'email', status: 'given' } }),
  'POST /api/v1/patients/:id/insurance': ({ version }, w) => ({
    body: {
      version,
      payerId: w.payer.id,
      memberNumber: 'M-1',
      priority: 'primary',
      validFrom: '2026-01-01',
    },
  }),
  'POST /api/v1/providers/:id/exceptions': ({ clinic }) => ({
    body: { clinicId: clinic, startsAt: inDays(1), endsAt: inDays(2), reason: 'Training day' },
  }),
  'PUT /api/v1/patients/:id/contacts/address': ({ version }) => ({
    body: {
      version,
      line1: '12 Emberwick Lane',
      city: 'Lakeview',
      region: 'IL',
      postalCode: '60601',
    },
  }),
  'PUT /api/v1/patients/:id/contacts/email': ({ version }) => ({
    body: { version, email: 'pat@example.com' },
  }),
  'PUT /api/v1/patients/:id/contacts/emergency': ({ version }) => ({
    body: { version, name: 'Sam Example', phone: PHONE },
  }),
  'PUT /api/v1/patients/:id/contacts/phone': ({ version }) => ({ body: { version, phone: PHONE } }),
  'PUT /api/v1/providers/:id/availability': ({ version, clinic }) => ({
    body: { version, clinicId: clinic, weekday: 1, blocks: [] },
  }),
  'PUT /api/v1/staff/:id/assignments': ({ clinic }) => ({
    body: { assignments: [{ clinicId: clinic, roles: ['nurse'] }] },
  }),
};

const accessOf = (route: string): Access => {
  const row = ROUTES[route]!;
  return typeof row === 'string' ? row : row[0];
};
const kindOf = (route: string): Kind | undefined => {
  const row = ROUTES[route]!;
  return typeof row === 'string' ? undefined : row[1];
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

const HOW_TO_ADD =
  'ROUTES in apps/api/test/permissions/routes.spec.ts lists every route, one on each line in ' +
  'alphabetical order, with the permission that docs/permissions-matrix.md gives it. A pull ' +
  'request that adds, renames or removes a route changes its row too. A route with an ID in ' +
  "its path is written as ['permission', 'kind']: the kind is a name from ROWS in the same " +
  'file, and says which row the ID is for. If no kind fits, add one to ROWS, as a function ' +
  'that makes such a row at the clinic it is given. If the route refuses an empty request, ' +
  'add what to send to REQUESTS.';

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

// Who gets in. These callers are made up: the guard reads the caller and no row.

const KEYS_WITH_ALL = 'a service client with every permission a key can hold';
const KEYS_WITH_NONE = 'a service client with no permission';
const NO_ROLE = 'a staff member without a role';
const CALLERS = [...ROLES, NO_ROLE, KEYS_WITH_ALL, KEYS_WITH_NONE] as const;
type Caller = (typeof CALLERS)[number];

function contextOf(caller: Caller, requestId: string): TenantContext {
  const accountId = NOBODY;
  const from = { clinicGroupId: GROUP, requestId };
  if (caller === 'patient') {
    return { ...from, actor: { kind: 'patient', accountId, patientId: NOBODY } };
  }
  if (caller === 'system_admin') return { ...from, actor: { kind: 'operator', accountId } };
  if (caller === KEYS_WITH_ALL || caller === KEYS_WITH_NONE) {
    const permissions = caller === KEYS_WITH_ALL ? SERVICE_CLIENT_PERMISSIONS : [];
    return { ...from, actor: { kind: 'service', clientId: NOBODY, permissions } };
  }
  return {
    ...from,
    actor: {
      kind: 'staff',
      accountId,
      staffMemberId: NOBODY,
      displayName: 'Test Person',
      clinicRoles: caller === NO_ROLE ? [] : [{ clinicId: CLINIC, role: caller }],
    },
  };
}

/** Whether the matrix lets the caller use the permission anywhere at all. */
function getsIn(caller: Caller, permission: Permission): boolean {
  if (caller === NO_ROLE || caller === KEYS_WITH_NONE) return false;
  if (caller === KEYS_WITH_ALL) {
    return (SERVICE_CLIENT_PERMISSIONS as readonly Permission[]).includes(permission);
  }
  return POLICY[permission].reach[caller] !== 'none';
}

// How far they reach. These callers and rows are real, in two clinic groups.

/** One group with the clinics North and South, where every caller works at North. Another group. */
async function makeWorld(t: TestApp) {
  const [group, otherGroup] = [await t.make.group(), await t.make.group()];
  const north = await t.make.clinic(group, { name: 'North' });
  const south = await t.make.clinic(group, { name: 'South' });
  const elsewhere = await t.make.clinic(otherGroup, { name: 'Elsewhere' });
  const callers = new Map<Role, { accountId: string; staffMemberId: string }>();
  for (const role of STAFF_ROLES) {
    // Real people, because the staff routes read the caller's roles again from the database.
    const { account, staffMember } = await t.make.staff(group, [{ clinic: north, role }]);
    callers.set(role, { accountId: account.id, staffMemberId: staffMember.id });
  }
  return {
    group,
    north,
    callers,
    payer: await t.make.payer(group),
    portalPatient: await t.make.patient(group, [north]),
    sites: {
      'their own row': { group, clinic: north },
      'their own clinic': { group, clinic: north },
      'their own group': { group, clinic: north },
      'another clinic': { group, clinic: south },
      'another group': { group: otherGroup, clinic: elsewhere },
    } satisfies Record<string, Site>,
  };
}
type World = Awaited<ReturnType<typeof makeWorld>>;
type Place = keyof World['sites'];
type Cell = 'clinic' | 'group' | 'own';
type Answer = 'done' | 'refused' | 'not found' | `status ${number}`;

/** Where a role asks, for a cell of the matrix. */
function placesOf(cell: Cell, kind: Kind): Place[] {
  if (GROUP_WIDE.includes(kind)) return ['their own group', 'another group'];
  const everywhere: Place[] = ['their own clinic', 'another clinic', 'another group'];
  // With `own`, the row at their own clinic is somebody else's.
  return cell === 'own' ? ['their own row', ...everywhere] : everywhere;
}

/** The answer that a cell of the matrix gives at a place. */
function answerOf(cell: Cell, place: Place): Answer {
  // A row of another clinic group looks the same as no row at all.
  if (place === 'another group') return 'not found';
  if (place === 'their own row' || place === 'their own group') return 'done';
  if (cell === 'group') return 'done';
  return cell === 'clinic' && place === 'their own clinic' ? 'done' : 'refused';
}

/** The caller with this role at North. With `owner`, the one whose row it is. */
function callerOf(w: World, role: Role, owner?: Row['owner']): TenantContext {
  const clinicGroupId = w.group.id;
  if (role === 'system_admin')
    return { clinicGroupId, actor: { kind: 'operator', accountId: NOBODY } };
  if (role === 'patient') {
    if (owner && !('patientId' in owner)) throw new Error('This row does not belong to a patient.');
    const patientId = owner?.patientId ?? w.portalPatient.id;
    return { clinicGroupId, actor: { kind: 'patient', accountId: NOBODY, patientId } };
  }
  if (owner && 'patientId' in owner) throw new Error('This row does not belong to a staff member.');
  return {
    clinicGroupId,
    actor: {
      kind: 'staff',
      ...(owner ?? w.callers.get(role)!),
      displayName: 'Test Person',
      clinicRoles: [{ clinicId: w.north.id, role }],
    },
  };
}

const REACH_CASES = Object.keys(ROUTES).flatMap((route) => {
  const [access, kind] = [accessOf(route), kindOf(route)];
  if (access === 'public' || access === 'signed-in' || !kind) return [];
  return ROLES.flatMap((role) => {
    const cell = POLICY[access].reach[role];
    return cell === 'none' ? [] : [{ route, role, cell, kind }];
  });
});

describe('the routes of the API', () => {
  let t: TestApp;
  let w: World;
  let caller: TenantContext | null = null;
  let calls = 0;

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
    await t.reset();
    w = await makeWorld(t);
  });
  afterAll(() => t.stop());

  async function send(route: string, params: Record<string, string>, ask: ReturnType<Ask> = {}) {
    const [method = '', path = ''] = route.split(' ');
    const url = path.replace(/:(\w+)/g, (_, name: string) => {
      const value = params[name];
      if (!value) throw new Error(`Nothing gives a value for ':${name}' of '${route}'.`);
      return value;
    });
    const verb = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
    const http = t.http();
    const request = http[verb](url).query(ask.query ?? {});
    return verb === 'get' ? request : request.send(ask.body ?? {});
  }

  /** Calls the route with nothing useful in it. Only the answer to "may you?" matters here. */
  async function call(route: string, as: Caller | null) {
    const requestId = `matrix-${(calls += 1)}`;
    caller = as ? contextOf(as, requestId) : null;
    const params = Object.fromEntries(
      [...route.matchAll(/:(\w+)/g)].map(([, name]) => [name!, NOBODY]),
    );
    const response = await send(route, params);
    // The guard writes this when it turns somebody away. A service that refuses a row does not.
    const turnedAway = await t.prisma.auditEvent.findMany({
      where: { requestId, resourceType: 'route', outcome: 'denied' },
    });
    return { status: response.status, turnedAway };
  }

  /** Makes a row of the kind at the place, and asks the route for it as the role. */
  async function reach(route: string, kind: Kind, role: Role, place: Place): Promise<Answer> {
    const site = w.sites[place];
    const row = await ROWS[kind](t, site);
    if (place === 'their own row' && !row.owner) {
      throw new Error(`ROWS.${kind} names no owner, and the matrix gives ${role} their own rows.`);
    }
    // Next to the ID of another group's row, the caller still names a clinic of their own.
    const named = site.group.id === w.group.id ? site.clinic.id : w.north.id;
    caller = callerOf(w, role, place === 'their own row' ? row.owner : undefined);
    const ask = REQUESTS[route]?.({ ...row, clinic: named }, w);
    const { status } = await send(route, row.params, ask);
    if (status >= 200 && status < 300) return 'done';
    return status === 403 ? 'refused' : status === 404 ? 'not found' : `status ${status}`;
  }

  it('are all in the table, and the table lists nothing that is gone', () => {
    const served = new Set(servedRoutes(t));
    const listed = Object.keys(ROUTES);
    const unlisted = sorted(served).filter((route) => !(route in ROUTES));
    const gone = listed.filter((route) => !served.has(route));
    const withoutKind = listed.filter(
      (route) =>
        typeof ROUTES[route] === 'string' && accessOf(route) !== 'public' && route.includes(':'),
    );
    const outOfOrder = listed.filter((route, at) => at > 0 && route < listed[at - 1]!);
    const problems = [
      ...unlisted.map((route) => `'${route}' is served, and ROUTES has no row for it.`),
      ...gone.map((route) => `'${route}' has a row in ROUTES, and is no longer served.`),
      ...withoutKind.map(
        (route) => `'${route}' takes an ID, and its row does not say which kind of row that is.`,
      ),
      ...outOfOrder.map((route) => `'${route}' is not in alphabetical order.`),
    ];
    if (problems.length > 0) throw new Error(`${problems.join('\n')}\n\n${HOW_TO_ADD}`);
  });

  it('declare the access that the table gives them', () => {
    const declared = declaredRoutes(t);
    const problems = sorted(new Set([...Object.keys(declared), ...Object.keys(ROUTES)])).flatMap(
      (route) => {
        if (!(route in ROUTES)) return [`'${route}' is declared, and ROUTES has no row for it.`];
        const [says, row] = [declared[route] ?? 'nothing', accessOf(route)];
        return says === row ? [] : [`'${route}' declares ${says}, and its row says ${row}.`];
      },
    );
    if (problems.length > 0) {
      throw new Error(
        `${problems.join('\n')}\n\nOne of the two is wrong, and docs/permissions-matrix.md ` +
          'says which. Compare the row with that page, and not with the controller.',
      );
    }
  });

  describe.each(Object.keys(ROUTES).map((route) => [route, accessOf(route)] as const))(
    '%s, which needs %s',
    (route, access) => {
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

      it.each(CALLERS)('gives %s the answer of the matrix', async (as) => {
        const allowed = access === 'signed-in' || getsIn(as, access);
        const { status, turnedAway } = await call(route, as);

        if (allowed) {
          // Past the guard. The made-up IDs and the empty body then get a 400, 404 or 403.
          expect(turnedAway).toEqual([]);
          expect(status).not.toBe(401);
          expect(status).toBeLessThan(500);
        } else {
          expect(status).toBe(403);
          expect(turnedAway).toMatchObject([{ action: access }]);
        }
      });
    },
  );

  it.each(REACH_CASES)('$route lets $role reach "$cell"', async ({ route, role, cell, kind }) => {
    const answers: Partial<Record<Place, Answer>> = {};
    const expected: Partial<Record<Place, Answer>> = {};
    for (const place of placesOf(cell, kind)) {
      answers[place] = await reach(route, kind, role, place);
      expected[place] = answerOf(cell, place);
    }

    expect(answers).toEqual(expected);
  });
});
