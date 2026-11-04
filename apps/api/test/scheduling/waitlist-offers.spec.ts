import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { addDays } from '@wardline/time';
import { WaitlistOffers } from '../../src/modules/scheduling';
import { startApp, type TenantContext, type TestApp } from '../app';
import { APPOINTMENTS, CHICAGO } from './booking-world';
import { OFFERS, WAITLIST, waitlistWorld, type WaitlistWorld } from './waitlist-world';

const HALF_AN_HOUR = 30 * 60_000;
/** How long an offer lasts in the test that lets one run out. */
const SHORT_MS = 40;

describe('offers to the waiting list', () => {
  let t: TestApp;
  let w: WaitlistWorld;
  const accept = (ctx: TenantContext, offerId: string) =>
    w.as(ctx).post(`${OFFERS}/${offerId}/accept`);
  const decline = (ctx: TenantContext, offerId: string) =>
    w.as(ctx).post(`${OFFERS}/${offerId}/decline`);
  const listed = async (ctx = w.as.front_desk) => {
    const { body } = await w.as(ctx).get(`${WAITLIST}?clinicId=${w.north.id}`).expect(200);
    return body.items as { id: string; offer: { id: string; status: string } | null }[];
  };
  const events = (type: string) =>
    t.prisma.outboxEvent.findMany({ where: { type }, orderBy: { id: 'asc' } });
  const appointmentsOf = (patient: { id: string }) =>
    t.prisma.appointment.findMany({ where: { patientId: patient.id } });

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => w.caller() });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await waitlistWorld(t);
  });

  describe('when an appointment is cancelled', () => {
    it('offers the time to whoever has waited longest, for half an hour', async () => {
      const nora = await w.join(w.patient);
      await w.join(w.omar);
      const before = Date.now();
      await w.cancelAt('10:00');

      const offers = await w.offers();
      expect(offers).toHaveLength(1);
      const [offer] = offers;
      expect(offer).toMatchObject({
        entryId: nora,
        providerId: w.provider.id,
        startsAt: new Date(w.at('10:00')),
        endsAt: new Date(w.at('10:20')),
        status: 'offered',
        appointmentId: null,
      });
      const lasts = offer!.expiresAt.getTime() - before;
      expect(lasts).toBeGreaterThanOrEqual(HALF_AN_HOUR);
      expect(lasts).toBeLessThan(HALF_AN_HOUR + 60_000);

      // Notifications learns of it from the event, which names nobody.
      const [made] = await events('waitlist.offer-made');
      expect(made?.payload).toEqual({
        offerId: offer!.id,
        entryId: nora,
        patientId: w.patient.id,
        clinicId: w.north.id,
        providerId: w.provider.id,
        startsAt: w.at('10:00'),
        endsAt: w.at('10:20'),
        expiresAt: offer!.expiresAt.toISOString(),
      });

      const [first, second] = await listed();
      expect(first?.offer).toEqual({
        id: offer!.id,
        entryId: nora,
        clinicId: w.north.id,
        timeZone: CHICAGO,
        providerId: w.provider.id,
        startsAt: w.at('10:00'),
        endsAt: w.at('10:20'),
        localDate: w.monday,
        localTime: '10:00',
        expiresAt: offer!.expiresAt.toISOString(),
        status: 'offered',
      });
      expect(second?.offer).toBeNull();
    });

    it('passes over entries that the time does not fit', async () => {
      const nurse = await w.secondProvider();
      await w.join(w.patient, { providerId: nurse.id });
      const early = await t.make.patient(w.group, [w.north]);
      await w.join(early, { earliest: addDays(w.monday, -3), latest: addDays(w.monday, -1) });
      const gone = await t.make.patient(w.group, [w.north]);
      await w.join(gone);
      await t.prisma.patient.update({ where: { id: gone.id }, data: { status: 'inactive' } });
      // A longer visit than the time that came free, with the next one booked.
      const long = await t.make.appointmentType(w.group, { minutes: 40 });
      const patient = await t.make.patient(w.group, [w.north]);
      await w.join(patient, { typeId: long.id });
      const of = { patient, clinic: w.north, provider: w.provider, type: w.type };
      await t.make.appointment(of, { startsAt: new Date(w.at('10:20')) });
      const omar = await w.join(w.omar);

      await w.cancelAt('10:00');
      expect((await w.offers()).map((offer) => offer.entryId)).toEqual([omar]);
    });

    it('offers nothing with less than two hours to go, or when nobody waits', async () => {
      await w.cancelAt('10:00');
      expect(await w.offers()).toEqual([]);

      await w.join(w.patient);
      const other = await t.make.patient(w.group, [w.north]);
      const of = { patient: other, clinic: w.north, provider: w.provider, type: w.type };
      const soon = await t.make.appointment(of, { startsAt: new Date(Date.now() + 90 * 60_000) });
      await w
        .as(w.as.front_desk)
        .post(`${APPOINTMENTS}/${soon.id}/cancel`)
        .send({ version: 1, reason: 'Cannot come' })
        .expect(200);
      await t.flushEvents();
      expect(await w.offers()).toEqual([]);
    });

    it('offers the old time of an appointment that was moved', async () => {
      const nora = await w.join(w.patient);
      const of = { patient: w.omar, clinic: w.north, provider: w.provider, type: w.type };
      const { id } = await t.make.appointment(of, { startsAt: new Date(w.at('10:00')) });
      await w
        .as(w.as.front_desk)
        .post(`${APPOINTMENTS}/${id}/reschedule`)
        .send({ version: 1, providerId: w.provider.id, startsAt: w.at('15:00') })
        .expect(201);
      await t.flushEvents();
      expect(await w.offers()).toMatchObject([
        { entryId: nora, startsAt: new Date(w.at('10:00')), status: 'offered' },
      ]);
    });
  });

  describe('accepting an offer', () => {
    it('books the time, takes the patient off the list and tells the others', async () => {
      const nora = await w.join(w.patient);
      await w.cancelAt('10:00');
      const offer = await w.openOffer(nora);

      const response = await accept(w.as.patient, offer.id);
      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        clinicId: w.north.id,
        providerId: w.provider.id,
        patient: { id: w.patient.id, name: 'Nora Quist' },
        type: { id: w.type.id },
        startsAt: w.at('10:00'),
        endsAt: w.at('10:20'),
        localTime: '10:00',
        status: 'booked',
        version: 1,
      });
      const appointmentId: string = response.body.id;

      expect(await w.offers()).toMatchObject([{ status: 'accepted', appointmentId }]);
      expect(await listed()).toEqual([]);
      const [booked] = (await events('appointment.booked')).slice(-1);
      expect(booked?.payload).toMatchObject({ appointmentId, patientId: w.patient.id });
      const audit = await t.prisma.auditEvent.findFirst({
        where: { action: 'appointment:book', resourceId: appointmentId },
      });
      expect(audit).toMatchObject({ outcome: 'allowed', patientId: w.patient.id });

      // The appointment is like any other: it shows on the day and can be cancelled.
      await w.as(w.as.patient).get(`${APPOINTMENTS}/${appointmentId}`).expect(200);
      const again = await accept(w.as.patient, offer.id);
      expect([again.status, again.body.code]).toEqual([409, 'offer-not-open']);
      const late = await decline(w.as.patient, offer.id);
      expect([late.status, late.body.code]).toEqual([409, 'offer-not-open']);
      expect(await appointmentsOf(w.patient)).toHaveLength(1);
    });

    it('can be done by the clinic’s staff for the patient', async () => {
      const nora = await w.join(w.patient);
      await w.cancelAt('10:00');
      const offer = await w.openOffer(nora);
      await accept(w.as.nurse, offer.id).expect(201);
      expect(await appointmentsOf(w.patient)).toHaveLength(1);
    });

    it('is taken once when two answers arrive together', async () => {
      const nora = await w.join(w.patient);
      await w.cancelAt('10:00');
      const offer = await w.openOffer(nora);
      const answers = await Promise.all([
        accept(w.as.patient, offer.id),
        accept(w.as.patient, offer.id),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
      expect(await appointmentsOf(w.patient)).toHaveLength(1);
    });

    it('is refused when the time was booked in the meantime', async () => {
      const nora = await w.join(w.patient);
      await w.cancelAt('10:00');
      const offer = await w.openOffer(nora);
      const booking = w.booking('10:00', { patientId: w.omar.id });
      await w
        .as(w.as.front_desk)
        .post(APPOINTMENTS)
        .set('Idempotency-Key', randomUUID())
        .send(booking)
        .expect(201);

      const response = await accept(w.as.patient, offer.id);
      expect([response.status, response.body.code]).toEqual([409, 'slot-taken']);
      expect(await appointmentsOf(w.patient)).toEqual([]);
      // Nora keeps her place on the list.
      expect((await listed()).map((entry) => entry.id)).toEqual([nora]);
    });

    it('is refused when the provider is away after all', async () => {
      const nora = await w.join(w.patient);
      await w.cancelAt('10:00');
      const offer = await w.openOffer(nora);
      await t.prisma.availabilityException.create({
        data: {
          clinicGroupId: w.group.id,
          providerId: w.provider.id,
          clinicId: w.north.id,
          startsAt: new Date(w.at('09:00')),
          endsAt: new Date(w.at('12:00')),
          reason: 'Training',
        },
      });
      const response = await accept(w.as.patient, offer.id);
      expect([response.status, response.body.code]).toEqual([409, 'slot-taken']);
      expect(await appointmentsOf(w.patient)).toEqual([]);
    });

    it('is for the patient and the clinic’s staff only', async () => {
      const nora = await w.join(w.patient);
      await w.cancelAt('10:00');
      const offer = await w.openOffer(nora);
      await accept(w.asOmar, offer.id).expect(403);
      await decline(w.asOmar, offer.id).expect(403);
      await accept(await w.southDesk(), offer.id).expect(403);
      await accept(w.as.physician, offer.id).expect(403);
      await accept(w.as.patient, '0197a5b0-0000-7000-8000-00000000000a').expect(404);
      expect(await w.offers()).toMatchObject([{ status: 'offered' }]);
      expect(await appointmentsOf(w.patient)).toEqual([]);
    });
  });

  describe('with room for two at a time', () => {
    beforeEach(async () => {
      await t.reset();
      w = await waitlistWorld(t, { capacity: 2 });
    });

    it('books the offered place beside the appointment that stayed', async () => {
      const other = await t.make.patient(w.group, [w.north]);
      const of = { patient: other, clinic: w.north, provider: w.provider, type: w.type };
      await t.make.appointment(of, { startsAt: new Date(w.at('10:00')) });
      const nora = await w.join(w.patient);
      await w.cancelAt('10:00');

      const offer = await w.openOffer(nora);
      await accept(w.as.patient, offer.id).expect(201);
      const at = await t.prisma.appointment.count({
        where: { startsAt: new Date(w.at('10:00')), status: { not: 'cancelled' } },
      });
      expect(at).toBe(2);
    });
  });

  describe('letting an offer go', () => {
    it('gives the time to the next in line, and never to the same person twice', async () => {
      const nora = await w.join(w.patient);
      const omar = await w.join(w.omar);
      await w.cancelAt('10:00');
      const first = await w.openOffer(nora);

      const declined = await decline(w.as.patient, first.id);
      expect(declined.status).toBe(200);
      expect(declined.body).toMatchObject({ id: first.id, status: 'declined' });
      const second = await w.openOffer(omar);
      expect(second.startsAt).toEqual(first.startsAt);
      expect(await events('waitlist.offer-made')).toHaveLength(2);

      // Omar lets it go too. Nora said no before, so nobody is asked again.
      await decline(w.as.front_desk, second.id).expect(200);
      expect((await w.offers()).map((offer) => offer.status)).toEqual(['declined', 'declined']);
      // Both still wait for other times.
      expect((await listed()).map((entry) => entry.id)).toEqual([nora, omar]);

      await w.cancelAt('11:00');
      expect((await w.openOffer(nora)).startsAt).toEqual(new Date(w.at('11:00')));
    });

    it('withdraws the offer of someone who leaves the list', async () => {
      const nora = await w.join(w.patient);
      const omar = await w.join(w.omar);
      await w.cancelAt('10:00');
      const first = await w.openOffer(nora);

      await w.as(w.as.patient).delete(`${WAITLIST}/${nora}`).expect(204);
      const [withdrawn, next] = await w.offers();
      expect(withdrawn).toMatchObject({ id: first.id, status: 'withdrawn' });
      expect(next).toMatchObject({ entryId: omar, status: 'offered' });
      const answer = await accept(w.as.patient, first.id);
      expect([answer.status, answer.body.code]).toEqual([409, 'offer-not-open']);
    });

    it('goes to the next in line when nobody answers in time', async () => {
      const nora = await w.join(w.patient);
      const omar = await w.join(w.omar);
      await w.cancelAt('10:00');
      const first = await w.openOffer(nora);
      const job = t.app.get(WaitlistOffers);

      // Nothing has run out yet, so the job leaves the offer alone.
      expect(await job.expireDue()).toBe(0);

      // Half an hour is too long to wait here, so this offer runs out in a moment.
      await t.prisma.waitlistOffer.update({
        where: { id: first.id },
        data: { expiresAt: new Date(Date.now() + SHORT_MS) },
      });
      const [waiting] = await listed(w.as.patient);
      expect(waiting?.offer).toMatchObject({ id: first.id, status: 'offered' });

      await sleep(SHORT_MS);
      expect(await job.expireDue()).toBe(1);
      const [expired, next] = await w.offers();
      expect(expired).toMatchObject({ id: first.id, status: 'expired' });
      expect(next).toMatchObject({ entryId: omar, status: 'offered' });
      expect(next!.expiresAt.getTime() - Date.now()).toBeGreaterThan(HALF_AN_HOUR - 60_000);

      // Too late for Nora, who stays on the list. A second run finds nothing to do.
      const late = await accept(w.as.patient, first.id);
      expect([late.status, late.body.code]).toEqual([409, 'offer-not-open']);
      expect(await job.expireDue()).toBe(0);
      expect((await listed()).map((entry) => entry.id)).toEqual([nora, omar]);
    });
  });
});
