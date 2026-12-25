import { RequestMethod, type Type } from '@nestjs/common';
import { MetadataScanner } from '@nestjs/core';
import { POLICY, ROLES, type Permission, type Role } from '@wardline/permissions';
import type { Response } from 'supertest';
import { VisitsModule } from '../../src/modules/visits';
import { startApp, type TenantContext, type TestApp } from '../app';
import { clinicGroup } from '../scheduling/world';
import { NOTE_TEXT, visitWorld, type VisitWorld } from './world';

interface Fixture {
  w: VisitWorld;
  /** Nora's open visit, with a signed note. */
  visitId: string;
  /** The appointment of that visit. */
  seenId: string;
  /** Another of her appointments, checked in and without a visit. */
  waitingId: string;
}

interface Route {
  name: string;
  permission: Permission;
  /** The status when the role is allowed. */
  status: number;
  call(http: ReturnType<TestApp['http']>, fixture: Fixture): PromiseLike<Response>;
}

/** Every route of the visits module, with the permission it needs. The patient is Nora. */
const ROUTES: Route[] = [
  {
    name: 'POST /visits',
    permission: 'visit:open',
    status: 201,
    call: (http, { waitingId }) => http.post('/api/v1/visits').send({ appointmentId: waitingId }),
  },
  {
    name: 'GET /visits/:id',
    permission: 'visit:read',
    status: 200,
    call: (http, { visitId }) => http.get(`/api/v1/visits/${visitId}`),
  },
  {
    name: 'POST /visits/:id/complete',
    permission: 'visit:complete',
    status: 200,
    call: (http, { visitId }) =>
      http
        .post(`/api/v1/visits/${visitId}/complete`)
        .send({ version: 1, serviceCodes: [{ code: 'OV-20', quantity: 1 }] }),
  },
  {
    name: 'GET /patients/:id/visits',
    permission: 'visit:read',
    status: 200,
    call: (http, { w }) => http.get(`/api/v1/patients/${w.patient.id}/visits`),
  },
  {
    name: 'GET /appointments/:id/visit',
    permission: 'appointment:read',
    status: 200,
    call: (http, { seenId }) => http.get(`/api/v1/appointments/${seenId}/visit`),
  },
];

const CASES = ROUTES.flatMap((route) => ROLES.map((role) => [route.name, role, route] as const));

describe('visit routes and the permissions matrix', () => {
  let t: TestApp;
  let caller: TenantContext | null = null;

  async function fixture(): Promise<Fixture> {
    const w = await visitWorld(t);
    const { visit, appointment } = await w.openVisit();
    const waiting = await w.appointment();
    return { w, visitId: visit.id, seenId: appointment.id, waitingId: waiting.id };
  }

  /** What the tables hold, to show that a refused request changed nothing. */
  const contents = async () => ({
    visits: await t.prisma.visit.findMany({ orderBy: { id: 'asc' } }),
    appointments: await t.prisma.appointment.findMany({ orderBy: { id: 'asc' } }),
    history: await t.prisma.patientRecordVersion.count(),
    events: await t.prisma.outboxEvent.count(),
  });

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(() => t.reset());

  it('are all in this test', () => {
    const scanner = t.app.get(MetadataScanner);
    const controllers = Reflect.getMetadata('controllers', VisitsModule) as Type[];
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
    // Visits carry no note text for anybody. Notes have routes and a permission of their own.
    expect(response.text).not.toContain(NOTE_TEXT);
  });

  it.each(CASES)('%s as %s from another clinic group', async (_name, role: Role, route) => {
    const made = await fixture();
    const theirs = await clinicGroup(t.make);
    const before = await contents();
    caller = theirs.as[role];
    const response = await route.call(t.http(), made);

    expect([403, 404]).toContain(response.status);
    expect(response.text).not.toContain(made.visitId);
    expect(await contents()).toEqual(before);
  });

  it.each(ROLES)('the history of the patient shows %s no note text', async (role) => {
    const made = await fixture();
    caller = made.w.as.physician;
    await t
      .http()
      .post(`/api/v1/visits/${made.visitId}/complete`)
      .send({ version: 1, serviceCodes: [] })
      .expect(200);

    caller = made.w.as[role];
    const response = await t.http().get(`/api/v1/patients/${made.w.patient.id}/history`);
    const allowed = POLICY['patient.history:read'].reach[role] !== 'none';
    expect(response.status).toBe(allowed ? 200 : 403);
    if (allowed) {
      expect(response.body.items).toMatchObject([{ fieldGroup: 'visits', entityId: made.visitId }]);
    }
    expect(response.text).not.toContain(NOTE_TEXT);
  });
});
