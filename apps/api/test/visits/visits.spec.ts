import { randomUUID } from 'node:crypto';
import { Database } from '../../src/platform/database';
import { Outbox } from '../../src/platform/events';
import { VisitsService } from '../../src/modules/visits';
import { startApp, type TenantContext, type TestApp } from '../app';
import { asThePatient } from '../scheduling/booking-world';
import { asStaff } from '../scheduling/world';
import { NOTE_TEXT, VISITS, visitWorld, type VisitWorld } from './world';

const CODES = [
  { code: 'OV-20', quantity: 1 },
  { code: 'VAC.FLU', quantity: 2 },
];

describe('visits', () => {
  let t: TestApp;
  let w: VisitWorld;
  let caller: TenantContext | null = null;
  /** Set by the test that wants the last write of completing to fail. */
  let outboxDown = false;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  const open = (ctx: TenantContext, appointmentId: string) =>
    as(ctx).post(VISITS).send({ appointmentId });
  const complete = (ctx: TenantContext, visitId: string, body: object = {}) =>
    as(ctx)
      .post(`${VISITS}/${visitId}/complete`)
      .send({ version: 1, serviceCodes: CODES, ...body });
  const audits = (action: string) =>
    t.prisma.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } });
  const events = () => t.prisma.outboxEvent.findMany({ orderBy: { id: 'asc' } });
  const history = () => t.prisma.patientRecordVersion.findMany({ orderBy: { id: 'asc' } });
  /** What completing writes to, to show that a request changed nothing. */
  const contents = async () => ({
    visits: await t.prisma.visit.findMany({ orderBy: { id: 'asc' } }),
    appointments: await t.prisma.appointment.findMany({ orderBy: { id: 'asc' } }),
    history: await history(),
    events: await events(),
    completions: await audits('visit:complete'),
  });
  /** A physician at the south clinic only, where `patient` may or may not be registered. */
  const southPhysician = async () => {
    const role = { clinic: w.south, role: 'physician' as const };
    return asStaff(await t.make.staff(w.group, [role]), role);
  };

  beforeAll(async () => {
    const real = new Outbox();
    const outbox: Pick<Outbox, 'publish'> = {
      publish: (ctx, tx, type, payload) => {
        if (outboxDown) throw new Error('The outbox is down');
        return real.publish(ctx, tx, type, payload);
      },
    };
    t = await startApp({ authenticate: async () => caller, replace: [[Outbox, outbox]] });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    outboxDown = false;
    await t.reset();
    w = await visitWorld(t);
  });

  describe('opening', () => {
    it('opens the visit of a checked-in appointment, with history and an audit entry', async () => {
      const checkedIn = await w.appointment();
      const { body } = await open(w.as.nurse, checkedIn.id).expect(201);

      expect(body).toEqual({
        id: expect.any(String),
        appointmentId: checkedIn.id,
        patientId: w.patient.id,
        clinicId: w.north.id,
        providerId: w.provider.id,
        status: 'open',
        openedAt: expect.any(String),
        completedAt: null,
        serviceCodes: [],
        version: 1,
      });
      expect(await t.prisma.visit.findMany()).toMatchObject([
        { id: body.id, openedByAccountId: w.staff.nurse.account.id },
      ]);
      expect(await audits('visit:open')).toMatchObject([
        {
          resourceType: 'visit',
          resourceId: body.id,
          patientId: w.patient.id,
          clinicId: w.north.id,
        },
      ]);
      expect(await history()).toMatchObject([
        {
          patientId: w.patient.id,
          entityType: 'visit',
          entityId: body.id,
          fieldGroup: 'visits',
          before: null,
          after: { status: 'open' },
          changedBy: w.staff.nurse.account.id,
        },
      ]);
      // Opening is nobody's event, and the appointment stays checked in until the visit closes.
      expect(await events()).toEqual([]);
      expect(await t.prisma.appointment.findMany()).toMatchObject([
        { status: 'checked_in', version: 1 },
      ]);
    });

    it('answers a second call with the same visit, whoever makes it', async () => {
      const checkedIn = await w.appointment();
      const first = await open(w.as.nurse, checkedIn.id).expect(201);
      const second = await open(w.as.physician, checkedIn.id).expect(201);

      expect(second.body).toEqual(first.body);
      expect(await t.prisma.visit.count()).toBe(1);
      expect(await audits('visit:open')).toHaveLength(1);
      expect(await history()).toHaveLength(1);
      // The second caller was shown a visit, and that is on record.
      expect(await audits('visit:read')).toMatchObject([
        { resourceId: first.body.id, actorAccountId: w.staff.physician.account.id },
      ]);
    });

    it('opens one visit when two clinicians ask at the same moment', async () => {
      const checkedIn = await w.appointment();
      caller = w.as.physician;
      const send = () => t.http().post(VISITS).send({ appointmentId: checkedIn.id });
      const answers = await Promise.all([send(), send(), send()]);

      expect(answers.map((answer) => answer.status)).toEqual([201, 201, 201]);
      expect(new Set(answers.map((answer) => answer.body.id)).size).toBe(1);
      expect(await t.prisma.visit.count()).toBe(1);
    });

    it.each(['booked', 'confirmed', 'cancelled', 'no_show'] as const)(
      'refuses an appointment that is %s',
      async (status) => {
        const notHere = await w.appointment(status);
        const response = await open(w.as.physician, notHere.id);

        expect(response.status).toBe(422);
        expect(response.body.code).toBe('appointment-not-checked-in');
        expect(await t.prisma.visit.count()).toBe(0);
      },
    );

    it('answers 404 for an appointment that does not exist', async () => {
      const response = await open(w.as.physician, randomUUID());
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('appointment-not-found');
    });

    it('needs the role at the clinic of the appointment, not only a way to the patient', async () => {
      // Registered at both clinics, so the physician at the south clinic may read the record.
      await t.prisma.patientClinic.create({
        data: { clinicGroupId: w.group.id, patientId: w.patient.id, clinicId: w.south.id },
      });
      const checkedIn = await w.appointment();
      const visitor = await southPhysician();

      await open(visitor, checkedIn.id).expect(403);
      expect(await t.prisma.visit.count()).toBe(0);
      expect(await audits('visit:open')).toMatchObject([
        { outcome: 'denied', patientId: w.patient.id, clinicId: w.north.id },
      ]);

      const { visit } = await w.openVisit();
      await as(visitor).get(`${VISITS}/${visit.id}`).expect(200);
      await complete(visitor, visit.id).expect(403);
      expect(await t.prisma.visit.findUniqueOrThrow({ where: { id: visit.id } })).toMatchObject({
        status: 'open',
        version: 1,
      });
    });
  });

  describe('reading', () => {
    it('shows one visit without its notes, and records the read', async () => {
      const { visit, appointment } = await w.openVisit();
      const response = await as(w.as.billing).get(`${VISITS}/${visit.id}`).expect(200);

      expect(response.body).toMatchObject({
        id: visit.id,
        appointmentId: appointment.id,
        status: 'open',
        serviceCodes: [],
      });
      expect(response.text).not.toContain(NOTE_TEXT);
      expect(await audits('visit:read')).toMatchObject([
        {
          resourceType: 'visit',
          resourceId: visit.id,
          patientId: w.patient.id,
          clinicId: w.north.id,
          actorRoles: ['billing'],
          outcome: 'allowed',
        },
      ]);
    });

    it('lists the visits of a patient newest first, page by page', async () => {
      const first = (await w.openVisit()).visit;
      const second = (await w.openVisit('none')).visit;
      const third = (await w.openVisit('draft')).visit;
      const path = `/api/v1/patients/${w.patient.id}/visits`;

      const page = await as(w.as.front_desk).get(`${path}?limit=2`).expect(200);
      expect(page.body.items.map((item: { id: string }) => item.id)).toEqual([third.id, second.id]);
      const rest = await as(w.as.front_desk)
        .get(`${path}?limit=2&cursor=${page.body.nextCursor}`)
        .expect(200);
      expect(rest.body).toMatchObject({ items: [{ id: first.id }], nextCursor: null });

      expect(page.text + rest.text).not.toContain(NOTE_TEXT);
      expect(await audits('visit:read')).toMatchObject([
        { resourceIds: [third.id, second.id], patientId: w.patient.id },
        { resourceIds: [first.id], patientId: w.patient.id },
      ]);
      await as(w.as.front_desk).get(`${path}?cursor=nonsense`).expect(400);
    });

    it('lets the patient read their own visits, and nobody else', async () => {
      const { visit } = await w.openVisit();
      const other = await t.make.patient(w.group, [w.north]);

      await as(w.as.patient).get(`${VISITS}/${visit.id}`).expect(200);
      const list = await as(w.as.patient).get(`/api/v1/patients/${w.patient.id}/visits`);
      expect(list.body.items).toMatchObject([{ id: visit.id }]);

      await as(asThePatient(other)).get(`${VISITS}/${visit.id}`).expect(403);
      await as(asThePatient(other)).get(`/api/v1/patients/${w.patient.id}/visits`).expect(403);
      await as(w.as.system_admin).get(`${VISITS}/${visit.id}`).expect(403);
    });

    it('tells whoever may read an appointment whether it has a visit', async () => {
      const waiting = await w.appointment();
      const path = (id: string) => `/api/v1/appointments/${id}/visit`;
      const none = await as(w.as.front_desk).get(path(waiting.id));
      expect(none.status).toBe(404);
      expect(none.body.code).toBe('visit-not-found');

      const { visit, appointment } = await w.openVisit();
      const { body } = await as(w.as.front_desk).get(path(appointment.id)).expect(200);
      expect(body).toEqual({
        id: visit.id,
        appointmentId: appointment.id,
        status: 'open',
        openedAt: visit.openedAt.toISOString(),
        completedAt: null,
      });
      expect(await audits('appointment:read')).toMatchObject([
        { resourceType: 'appointment', resourceId: waiting.id },
        { resourceType: 'appointment', resourceId: appointment.id },
        { resourceType: 'visit', resourceId: visit.id, patientId: w.patient.id },
      ]);

      // The appointment's rule, not the visit's: a desk at another clinic is refused.
      await as(await w.southDesk())
        .get(path(appointment.id))
        .expect(403);
    });
  });

  describe('completing', () => {
    it('closes the visit and its appointment, and publishes visit.completed', async () => {
      const { visit, appointment } = await w.openVisit();
      const { body } = await complete(w.as.physician, visit.id).expect(200);

      expect(body).toMatchObject({
        id: visit.id,
        status: 'completed',
        completedAt: expect.any(String),
        serviceCodes: CODES,
        version: 2,
      });
      expect(await t.prisma.visit.findUniqueOrThrow({ where: { id: visit.id } })).toMatchObject({
        status: 'completed',
        completedByAccountId: w.staff.physician.account.id,
        version: 2,
      });
      expect(
        await t.prisma.appointment.findUniqueOrThrow({ where: { id: appointment.id } }),
      ).toMatchObject({ status: 'completed', version: 2 });

      const published = await events();
      expect(published).toMatchObject([{ type: 'visit.completed', clinicGroupId: w.group.id }]);
      expect(published[0]?.payload).toEqual({
        visitId: visit.id,
        appointmentId: appointment.id,
        clinicId: w.north.id,
        patientId: w.patient.id,
        providerId: w.provider.id,
        serviceCodes: CODES,
        appointmentStartsAt: appointment.startsAt.toISOString(),
        openedAt: visit.openedAt.toISOString(),
        completedAt: body.completedAt,
      });
      const completions = await audits('visit:complete');
      expect(completions).toHaveLength(2);
      expect(completions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ resourceType: 'visit', resourceId: visit.id }),
          expect.objectContaining({ resourceType: 'appointment', resourceId: appointment.id }),
        ]),
      );
      expect(completions.every((entry) => entry.patientId === w.patient.id)).toBe(true);
      expect(await history()).toMatchObject([
        {
          entityType: 'visit',
          entityId: visit.id,
          fieldGroup: 'visits',
          before: { status: 'open' },
          after: { status: 'completed', serviceCodes: CODES },
        },
      ]);
    });

    it('changes nothing when it is repeated', async () => {
      const { visit } = await w.openVisit();
      const first = await complete(w.as.physician, visit.id).expect(200);
      const before = await contents();

      // As a retry sends it: the version it was shown, and the same codes in any order.
      const again = await complete(w.as.physician, visit.id, {
        serviceCodes: [...CODES].reverse(),
      }).expect(200);

      expect(again.body).toEqual(first.body);
      expect(await contents()).toEqual(before);
      expect(before.events).toHaveLength(1);
      expect(await audits('visit:read')).toMatchObject([{ resourceId: visit.id }]);
    });

    it('refuses other service codes for a visit that is already completed', async () => {
      const { visit } = await w.openVisit();
      await complete(w.as.physician, visit.id).expect(200);
      const before = await contents();

      const response = await complete(w.as.physician, visit.id, {
        version: 2,
        serviceCodes: [{ code: 'OV-40', quantity: 1 }],
      });
      expect(response.status).toBe(409);
      expect(response.body.code).toBe('visit-already-completed');
      expect(await contents()).toEqual(before);
    });

    it('completes once when two requests arrive at the same moment', async () => {
      const { visit } = await w.openVisit();
      caller = w.as.physician;
      const send = () =>
        t.http().post(`${VISITS}/${visit.id}/complete`).send({ version: 1, serviceCodes: CODES });
      const answers = await Promise.all([send(), send(), send()]);

      expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
      expect(await events()).toHaveLength(1);
      expect(await audits('visit:complete')).toHaveLength(2);
      expect(await history()).toHaveLength(1);
      expect(await t.prisma.visit.findUniqueOrThrow({ where: { id: visit.id } })).toMatchObject({
        version: 2,
      });
    });

    it('is all or nothing: when the event cannot be written, nothing else is', async () => {
      const { visit } = await w.openVisit();
      const before = await contents();
      outboxDown = true;

      await complete(w.as.physician, visit.id).expect(500);

      expect(await contents()).toEqual(before);
      expect(before.visits).toMatchObject([{ status: 'open', version: 1 }]);
      expect(before.appointments).toMatchObject([{ status: 'checked_in', version: 1 }]);
    });

    it.each(['draft', 'none'] as const)('needs a signed note: %s is not enough', async (note) => {
      const { visit } = await w.openVisit(note);
      const before = await contents();
      const response = await complete(w.as.physician, visit.id);

      expect(response.status).toBe(422);
      expect(response.body.code).toBe('visit-note-not-signed');
      expect(await contents()).toEqual(before);
    });

    it('refuses a version that is out of date', async () => {
      const { visit } = await w.openVisit();
      const response = await complete(w.as.physician, visit.id, { version: 7 });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe('outdated-version');
      expect(await events()).toEqual([]);
    });

    it('takes a visit with nothing to bill, and keeps codes in upper case', async () => {
      const nothing = (await w.openVisit()).visit;
      const empty = await complete(w.as.physician, nothing.id, { serviceCodes: [] }).expect(200);
      expect(empty.body.serviceCodes).toEqual([]);

      const typed = (await w.openVisit()).visit;
      const { body } = await complete(w.as.physician, typed.id, {
        serviceCodes: [{ code: ' ov-20 ', quantity: 3 }],
      }).expect(200);
      expect(body.serviceCodes).toEqual([{ code: 'OV-20', quantity: 3 }]);
    });

    it.each([
      ['the same code twice', [CODES[0], CODES[0]]],
      ['a quantity of zero', [{ code: 'OV-20', quantity: 0 }]],
      ['a code with a space in it', [{ code: 'OV 20', quantity: 1 }]],
    ])('refuses %s', async (_what, serviceCodes) => {
      const { visit } = await w.openVisit();
      const response = await complete(w.as.physician, visit.id, { serviceCodes });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('invalid-request');
      expect(await events()).toEqual([]);
    });

    it('is for physicians: a nurse may open a visit and not complete it', async () => {
      const { visit } = await w.openVisit();
      await complete(w.as.nurse, visit.id).expect(403);
      await complete(w.as.patient, visit.id).expect(403);
      await complete(w.as.physician, randomUUID()).expect(404);
      expect(await events()).toEqual([]);
    });

    it('refuses a physician from another clinic who can only read the visit, and records it', async () => {
      // Registered at both clinics, so the south physician reaches the record and may read it.
      await t.prisma.patientClinic.create({
        data: { clinicGroupId: w.group.id, patientId: w.patient.id, clinicId: w.south.id },
      });
      const { visit } = await w.openVisit();
      const visitor = await southPhysician();
      const before = await contents();

      await as(visitor).get(`${VISITS}/${visit.id}`).expect(200);
      const response = await complete(visitor, visit.id);
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('forbidden');
      expect(await contents()).toEqual(before);
      expect(await audits('visit:complete')).toMatchObject([
        { resourceType: 'visit', patientId: w.patient.id, clinicId: w.north.id, outcome: 'denied' },
      ]);
    });
  });

  describe('locking the visit for another module', () => {
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    it('returns the patient and the clinic of an open visit', async () => {
      const { visit } = await w.openVisit();
      const shared = await t.app
        .get(Database)
        .transaction(w.as.physician, (tx) =>
          t.app.get(VisitsService).lockOpen(w.as.physician, tx, visit.id),
        );
      expect(shared).toMatchObject({
        id: visit.id,
        patientId: w.patient.id,
        clinicId: w.north.id,
        appointmentId: visit.appointmentId,
        status: 'open',
      });
    });

    it('refuses a visit that is no longer open', async () => {
      const { visit } = await w.openVisit();
      await complete(w.as.physician, visit.id).expect(200);
      await expect(
        t.app
          .get(Database)
          .transaction(w.as.physician, (tx) =>
            t.app.get(VisitsService).lockOpen(w.as.physician, tx, visit.id),
          ),
      ).rejects.toMatchObject({ status: 409, code: 'visit-not-open' });
    });

    it('holds the visit, so a completion at the same moment waits for it', async () => {
      const { visit } = await w.openVisit();
      const order: string[] = [];

      const holder = t.app.get(Database).transaction(w.as.physician, async (tx) => {
        await t.app.get(VisitsService).lockOpen(w.as.physician, tx, visit.id);
        await delay(200);
        order.push('held');
      });
      const completer = (async () => {
        await delay(40);
        await complete(w.as.physician, visit.id).expect(200);
        order.push('completed');
      })();
      await Promise.all([holder, completer]);

      // The completion could not take the visit until the holder let go.
      expect(order).toEqual(['held', 'completed']);
      expect(await t.prisma.visit.findUniqueOrThrow({ where: { id: visit.id } })).toMatchObject({
        status: 'completed',
      });
    });
  });

  describe('the history of the patient', () => {
    it('shows when a visit was opened and completed, to those who may read visits', async () => {
      const checkedIn = await w.appointment();
      const opened = await open(w.as.nurse, checkedIn.id).expect(201);
      await t.make.visitNote(
        { id: opened.body.id, clinicGroupId: w.group.id },
        w.staff.physician.account,
        { status: 'signed' },
      );
      await complete(w.as.physician, opened.body.id).expect(200);

      const { body } = await as(w.as.front_desk)
        .get(`/api/v1/patients/${w.patient.id}/history`)
        .expect(200);
      expect(body.withheld).toEqual(['allergies']);
      expect(body.items).toMatchObject([
        {
          fieldGroup: 'visits',
          entityType: 'visit',
          entityId: opened.body.id,
          changedBy: w.staff.physician.account.id,
          before: { status: 'open' },
          after: { status: 'completed', serviceCodes: CODES },
        },
        {
          fieldGroup: 'visits',
          entityType: 'visit',
          entityId: opened.body.id,
          changedBy: w.staff.nurse.account.id,
          before: null,
          after: { status: 'open' },
        },
      ]);
      expect(await audits('patient.history:read')).toMatchObject([{ fieldGroups: ['visits'] }]);
    });
  });
});
