import { randomUUID } from 'node:crypto';
import { RequestMethod, type Type } from '@nestjs/common';
import { MetadataScanner } from '@nestjs/core';
import { POLICY, ROLES, type Permission, type Role } from '@wardline/permissions';
import { addDays } from '@wardline/time';
import type { Response } from 'supertest';
import { SchedulingModule } from '../../src/modules/scheduling';
import { startApp, type TenantContext, type TestApp } from '../app';
import { bookingWorld, type BookingWorld } from './booking-world';
import { block, clinicGroup } from './world';

interface Fixture {
  w: BookingWorld;
  typeId: string;
  exceptionId: string;
  /** Nora's appointment with the physician, still to come. */
  appointmentId: string;
  /** One of hers that began an hour ago. */
  startedId: string;
  /** A second type, which Nora does not wait for yet. */
  otherTypeId: string;
  /** Nora's place on the north clinic's waiting list, with an offer that is still open. */
  entryId: string;
  offerId: string;
}

interface Route {
  name: string;
  permission: Permission;
  /** The status when the role is allowed. */
  status: number;
  /** Roles that hold the permission, and that this route still refuses. */
  refuses?: readonly Role[];
  call(http: ReturnType<TestApp['http']>, fixture: Fixture): PromiseLike<Response>;
}

const TOMORROW = () => new Date(Date.now() + 86_400_000).toISOString();
const NEXT_WEEK = () => new Date(Date.now() + 7 * 86_400_000).toISOString();
/** A Monday after the exception that the fixture makes, when the physician works again. */
const later = (w: BookingWorld, time: string) => w.at(time, addDays(w.monday, 7));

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
  {
    name: 'GET /appointments',
    permission: 'appointment:read',
    status: 200,
    // A patient holds the permission for their own appointments, not for a clinic's day.
    refuses: ['patient'],
    call: (http, { w }) =>
      http.get(`/api/v1/appointments?clinicId=${w.north.id}&from=${w.monday}&to=${w.monday}`),
  },
  {
    name: 'GET /appointments/:id',
    permission: 'appointment:read',
    status: 200,
    call: (http, { appointmentId }) => http.get(`/api/v1/appointments/${appointmentId}`),
  },
  {
    name: 'GET /patients/:id/appointments',
    permission: 'appointment:read',
    status: 200,
    call: (http, { w }) => http.get(`/api/v1/patients/${w.patient.id}/appointments`),
  },
  {
    name: 'POST /appointments',
    permission: 'appointment:book',
    status: 201,
    call: (http, { w }) =>
      http
        .post('/api/v1/appointments')
        .set('Idempotency-Key', randomUUID())
        .send(w.booking('10:00', { startsAt: later(w, '10:00') })),
  },
  {
    name: 'POST /appointments/:id/reschedule',
    permission: 'appointment:reschedule',
    status: 201,
    call: (http, { w, appointmentId }) =>
      http
        .post(`/api/v1/appointments/${appointmentId}/reschedule`)
        .send({ version: 1, providerId: w.provider.id, startsAt: later(w, '11:00') }),
  },
  {
    name: 'POST /appointments/:id/cancel',
    permission: 'appointment:cancel',
    status: 200,
    call: (http, { appointmentId }) =>
      http
        .post(`/api/v1/appointments/${appointmentId}/cancel`)
        .send({ version: 1, reason: 'Cannot come' }),
  },
  {
    name: 'POST /appointments/:id/confirm',
    permission: 'appointment:book',
    status: 200,
    call: (http, { appointmentId }) => http.post(`/api/v1/appointments/${appointmentId}/confirm`),
  },
  {
    name: 'POST /appointments/:id/no-show',
    permission: 'appointment:check-in',
    status: 200,
    call: (http, { startedId }) => http.post(`/api/v1/appointments/${startedId}/no-show`),
  },
  {
    name: 'POST /waitlist',
    permission: 'waitlist:manage',
    status: 201,
    call: (http, { w, otherTypeId }) =>
      http.post('/api/v1/waitlist').send({
        patientId: w.patient.id,
        clinicId: w.north.id,
        typeId: otherTypeId,
        earliest: w.monday,
        latest: addDays(w.monday, 14),
      }),
  },
  {
    name: 'GET /waitlist',
    permission: 'waitlist:manage',
    status: 200,
    call: (http, { w }) => http.get(`/api/v1/waitlist?clinicId=${w.north.id}`),
  },
  {
    name: 'DELETE /waitlist/:id',
    permission: 'waitlist:manage',
    status: 204,
    call: (http, { entryId }) => http.delete(`/api/v1/waitlist/${entryId}`),
  },
  {
    name: 'POST /waitlist-offers/:id/accept',
    permission: 'waitlist:manage',
    status: 201,
    call: (http, { offerId }) => http.post(`/api/v1/waitlist-offers/${offerId}/accept`),
  },
  {
    name: 'POST /waitlist-offers/:id/decline',
    permission: 'waitlist:manage',
    status: 200,
    call: (http, { offerId }) => http.post(`/api/v1/waitlist-offers/${offerId}/decline`),
  },
];

const CASES = ROUTES.flatMap((route) => ROLES.map((role) => [route.name, role, route] as const));

describe('scheduling routes and the permissions matrix', () => {
  let t: TestApp;
  let caller: TenantContext | null = null;

  async function fixture(): Promise<Fixture> {
    // Its appointment type can be booked by patients, so that they may search for its slots.
    const w = await bookingWorld(t);
    const { type } = w;
    const of = { patient: w.patient, clinic: w.north, provider: w.provider, type };
    const appointment = await t.make.appointment(of, { startsAt: new Date(w.at('09:00')) });
    const started = await t.make.appointment(of, { startsAt: new Date(Date.now() - 3_600_000) });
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
    const other = await t.make.appointmentType(w.group, { minutes: 20, patientBookable: true });
    const entry = await t.prisma.waitlistEntry.create({
      data: {
        clinicGroupId: w.group.id,
        patientId: w.patient.id,
        clinicId: w.north.id,
        typeId: type.id,
        earliest: new Date(w.monday),
        latest: new Date(addDays(w.monday, 14)),
      },
    });
    const offered = new Date(later(w, '14:00'));
    const offer = await t.prisma.waitlistOffer.create({
      data: {
        clinicGroupId: w.group.id,
        entryId: entry.id,
        providerId: w.provider.id,
        startsAt: offered,
        endsAt: new Date(offered.getTime() + 20 * 60_000),
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });
    return {
      w,
      otherTypeId: other.id,
      entryId: entry.id,
      offerId: offer.id,
      typeId: type.id,
      exceptionId: exception.id,
      appointmentId: appointment.id,
      startedId: started.id,
    };
  }

  /** What the tables hold, to show that a refused request changed nothing. */
  const contents = async () => ({
    providers: await t.prisma.provider.count(),
    versions: (await t.prisma.provider.findMany({ orderBy: { id: 'asc' } })).map((p) => p.version),
    blocks: await t.prisma.providerAvailability.count(),
    exceptions: await t.prisma.availabilityException.count({ where: { deletedAt: null } }),
    types: await t.prisma.appointmentType.findMany({ orderBy: { id: 'asc' } }),
    appointments: await t.prisma.appointment.findMany({ orderBy: { id: 'asc' } }),
    waiting: await t.prisma.waitlistEntry.findMany({ orderBy: { id: 'asc' } }),
    offers: await t.prisma.waitlistOffer.findMany({ orderBy: { id: 'asc' } }),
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

    if (route.refuses?.includes(role)) {
      expect(response.status).toBe(403);
      expect(await contents()).toEqual(before);
    } else if (POLICY[route.permission].reach[role] !== 'none') {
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
