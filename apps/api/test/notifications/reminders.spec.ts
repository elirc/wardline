import { randomUUID } from 'node:crypto';
import type { Db } from '@wardline/db';
import type { EventPayloads } from '@wardline/events';
import { addDays, toInstant } from '@wardline/time';
import { ReminderSender } from '../../src/modules/notifications';
import { systemContext } from '../../src/platform/context';
import { Database } from '../../src/platform/database';
import { Outbox } from '../../src/platform/events';
import { MessageGateway, type OutgoingMessage } from '../../src/platform/messages';
import { startApp, type TenantContext, type TestApp } from '../app';
import {
  APPOINTMENTS,
  bookingWorld,
  CHICAGO,
  type BookingWorld,
} from '../scheduling/booking-world';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PHONE = '+1 312 555 0142';

describe('appointment reminders', () => {
  let t: TestApp;
  let w: BookingWorld;
  let sender: ReminderSender;
  let caller: TenantContext | null = null;

  const sent: (OutgoingMessage & { key: string })[] = [];
  const gateway = {
    failures: 0,
    slowMs: 0,
    send: async (message: OutgoingMessage, key: string) => {
      if (gateway.slowMs) await new Promise((resolve) => setTimeout(resolve, gateway.slowMs));
      if (gateway.failures > 0) {
        gateway.failures -= 1;
        throw new Error('The message provider answered 503');
      }
      sent.push({ ...message, key });
    },
  };

  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  const book = async (time: string) => {
    const response = await as(w.as.front_desk)
      .post(APPOINTMENTS)
      .set('Idempotency-Key', randomUUID())
      .send(w.booking(time))
      .expect(201);
    await t.flushEvents();
    return response.body as { id: string; startsAt: string };
  };
  const cancel = async (id: string) => {
    await as(w.as.front_desk)
      .post(`${APPOINTMENTS}/${id}/cancel`)
      .send({ version: 1, reason: 'Asked to' })
      .expect(200);
    await t.flushEvents();
  };
  const reminders = (appointmentId?: string) =>
    t.prisma.reminder.findMany({
      where: appointmentId ? { appointmentId } : {},
      orderBy: { sendAt: 'asc' },
    });
  const deliveries = () => t.prisma.messageDelivery.findMany({ orderBy: { id: 'asc' } });
  /** What became of an appointment's reminders, by channel. */
  const outcomes = async (appointmentId: string) =>
    Object.fromEntries(
      (await reminders(appointmentId)).map(({ channel, status, skippedReason }) => [
        channel,
        skippedReason ? `${status}: ${skippedReason}` : status,
      ]),
    );

  /** Puts an email address and a phone number in a patient's record. Returns the address. */
  async function contacts(patient: { id: string; clinicGroupId: string }, phone = PHONE) {
    const email = `patient-${randomUUID().slice(0, 8)}@example.com`;
    const of = { clinicGroupId: patient.clinicGroupId, patientId: patient.id };
    await t.prisma.patientContact.createMany({
      data: [
        { ...of, kind: 'email', email },
        { ...of, kind: 'phone', phone },
      ],
    });
    return email;
  }
  const consent = (
    patient: { id: string; clinicGroupId: string },
    kind: 'email' | 'sms',
    status: 'given' | 'withdrawn' = 'given',
  ) =>
    t.prisma.consent.create({
      data: {
        clinicGroupId: patient.clinicGroupId,
        patientId: patient.id,
        kind,
        status,
        effectiveAt: new Date(Date.now() - MINUTE),
      },
    });
  const publish = <T extends keyof EventPayloads>(
    clinicGroupId: string,
    type: T,
    payload: EventPayloads[T],
  ) => {
    const ctx = systemContext(clinicGroupId, 'test');
    return t.app
      .get(Database)
      .transaction(ctx, (tx: Db) => t.app.get(Outbox).publish(ctx, tx, type, payload));
  };
  /** The moment when everything made so far is due, and no appointment has begun. */
  const whenAllAreDue = async () => (await reminders()).at(-1)!.sendAt;

  beforeAll(async () => {
    t = await startApp({
      authenticate: async () => caller,
      replace: [[MessageGateway, gateway]],
    });
    sender = t.app.get(ReminderSender);
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    sent.length = 0;
    gateway.failures = 0;
    gateway.slowMs = 0;
    w = await bookingWorld(t);
  });

  describe('planning', () => {
    it('plans an email for nine the day before at the clinic, and an SMS two hours ahead', async () => {
      const { id, startsAt } = await book('10:00');

      expect(await reminders(id)).toMatchObject([
        {
          channel: 'email',
          lead: 'day_before',
          status: 'pending',
          sendAt: toInstant(addDays(w.monday, -1), '09:00', CHICAGO),
        },
        {
          channel: 'sms',
          lead: 'two_hours',
          status: 'pending',
          sendAt: new Date(new Date(startsAt).getTime() - 2 * HOUR),
        },
      ]);
    });

    it('plans nothing whose moment had passed when the appointment was booked', async () => {
      const soon = await t.make.appointment(
        { patient: w.patient, clinic: w.north, provider: w.provider, type: w.type },
        { startsAt: new Date(Date.now() + HOUR) },
      );
      await publish(w.group.id, 'appointment.booked', {
        appointmentId: soon.id,
        patientId: w.patient.id,
        clinicId: w.north.id,
        providerId: w.provider.id,
        startsAt: soon.startsAt.toISOString(),
        endsAt: soon.endsAt.toISOString(),
      });
      await t.flushEvents();

      expect(await reminders(soon.id)).toEqual([]);
    });

    it('makes each reminder once, however many events name the appointment', async () => {
      const { id, startsAt } = await book('10:00');
      await publish(w.group.id, 'appointment.booked', {
        appointmentId: id,
        patientId: w.patient.id,
        clinicId: w.north.id,
        providerId: w.provider.id,
        startsAt,
        endsAt: new Date(new Date(startsAt).getTime() + 20 * MINUTE).toISOString(),
      });
      await t.flushEvents();

      expect(await reminders(id)).toHaveLength(2);
    });

    it('cancels the reminders of a cancelled appointment', async () => {
      const { id } = await book('10:00');
      await cancel(id);

      expect(await outcomes(id)).toEqual({ email: 'cancelled', sms: 'cancelled' });
    });

    it('replaces the reminders when the appointment moves', async () => {
      const old = await book('10:00');
      const { body: moved } = await as(w.as.front_desk)
        .post(`${APPOINTMENTS}/${old.id}/reschedule`)
        .send({ version: 1, providerId: w.provider.id, startsAt: w.at('15:00') })
        .expect(201);
      await t.flushEvents();

      expect(await outcomes(old.id)).toEqual({ email: 'cancelled', sms: 'cancelled' });
      expect(await reminders(moved.id)).toMatchObject([
        { channel: 'email', status: 'pending' },
        {
          channel: 'sms',
          status: 'pending',
          sendAt: new Date(new Date(w.at('15:00')).getTime() - 2 * HOUR),
        },
      ]);
    });
  });

  describe('sending', () => {
    let address: string;
    beforeEach(async () => {
      address = await contacts(w.patient);
      await consent(w.patient, 'email');
      await consent(w.patient, 'sms');
    });

    it('sends nothing before its time', async () => {
      const { id } = await book('10:00');
      const [email] = await reminders(id);

      expect(await sender.sendDue(new Date(email!.sendAt.getTime() - 1))).toBe(0);
      expect(sent).toEqual([]);
    });

    it('sends each reminder when it is due, and keeps a record of it', async () => {
      const { id } = await book('10:00');
      const [email, sms] = await reminders(id);

      expect(await sender.sendDue(email!.sendAt)).toBe(1);
      expect(sent).toMatchObject([{ channel: 'email', to: address, key: `reminder.${email!.id}` }]);
      expect(await outcomes(id)).toEqual({ email: 'sent', sms: 'pending' });

      expect(await sender.sendDue(sms!.sendAt)).toBe(1);
      expect(sent[1]).toMatchObject({ channel: 'sms', to: PHONE });
      expect(await outcomes(id)).toEqual({ email: 'sent', sms: 'sent' });
      expect(await deliveries()).toMatchObject([
        { reminderId: email!.id, patientId: w.patient.id, channel: 'email', status: 'sent' },
        { reminderId: sms!.id, patientId: w.patient.id, channel: 'sms', status: 'sent' },
      ]);

      // A later run finds nothing left to do.
      expect(await sender.sendDue(new Date(sms!.sendAt.getTime() + MINUTE))).toBe(0);
      expect(sent).toHaveLength(2);
    });

    it('says the clinic, the date and the time at the clinic, and nothing else', async () => {
      const { id } = await book('14:20');
      await sender.sendDue(await whenAllAreDue());

      const year = w.monday.slice(0, 4);
      for (const { subject = '', body } of sent) {
        const text = `${subject} ${body}`;
        expect(text).toContain(w.north.name);
        expect(text).toContain('2:20 PM');
        expect(text).toMatch(new RegExp(`Monday, \\w+ \\d+, ${year}`));
        expect(text).not.toContain('Check-up');
        expect(text).not.toContain('Abara');
        expect(text).not.toContain('Quist');
      }
      expect(sent).toHaveLength(2);
      expect(await outcomes(id)).toEqual({ email: 'sent', sms: 'sent' });
    });

    it('records that the job read the address, once for each message it sends', async () => {
      await book('10:00');
      await sender.sendDue(await whenAllAreDue());

      const reads = await t.prisma.auditEvent.findMany({
        where: { action: 'patient.contact:read' },
      });
      const read = {
        actorKind: 'system',
        patientId: w.patient.id,
        fieldGroups: ['contact'],
        outcome: 'allowed',
      };
      expect(sent).toHaveLength(2);
      expect(reads).toMatchObject([read, read]);
    });

    it('sends on a channel only with consent for that channel', async () => {
      await consent(w.patient, 'sms', 'withdrawn');
      const { id } = await book('10:00');
      await sender.sendDue(await whenAllAreDue());

      expect(sent.map(({ channel }) => channel)).toEqual(['email']);
      expect(await outcomes(id)).toEqual({ email: 'sent', sms: 'skipped: no_consent' });
    });

    it('takes no recorded consent as no consent, and does not read the address', async () => {
      const other = await t.make.patient(w.group, [w.north]);
      await contacts(other);
      const response = await as(w.as.front_desk)
        .post(APPOINTMENTS)
        .set('Idempotency-Key', randomUUID())
        .send(w.booking('11:00', { patientId: other.id }))
        .expect(201);
      await t.flushEvents();
      await sender.sendDue(await whenAllAreDue());

      expect(sent).toEqual([]);
      expect(await outcomes(response.body.id)).toEqual({
        email: 'skipped: no_consent',
        sms: 'skipped: no_consent',
      });
      expect(await t.prisma.auditEvent.count({ where: { action: 'patient.contact:read' } })).toBe(
        0,
      );
    });

    it('skips a patient whose record has no address for the channel, or had it removed', async () => {
      await t.prisma.patientContact.updateMany({
        where: { patientId: w.patient.id, kind: 'phone' },
        data: { deletedAt: new Date() },
      });
      const { id } = await book('10:00');
      await sender.sendDue(await whenAllAreDue());

      expect(await outcomes(id)).toEqual({ email: 'sent', sms: 'skipped: no_address' });
    });

    it('sends nothing for an appointment that no longer stands, also when no event said so', async () => {
      const { id } = await book('10:00');
      // Cancelled, and the event has not arrived.
      await t.prisma.appointment.update({
        where: { id },
        data: { status: 'cancelled', cancelledReason: 'Asked to' },
      });
      await sender.sendDue(await whenAllAreDue());

      expect(sent).toEqual([]);
      expect(await outcomes(id)).toEqual({ email: 'cancelled', sms: 'cancelled' });
    });

    it('drops a reminder that comes up after the appointment began', async () => {
      const { id, startsAt } = await book('10:00');
      await sender.sendDue(new Date(startsAt));

      expect(sent).toEqual([]);
      expect(await outcomes(id)).toEqual({ email: 'skipped: too_late', sms: 'skipped: too_late' });
    });

    it('drops a reminder whose appointment begins while the run is still sending others', async () => {
      const first = await book('10:00');
      const second = await book('10:20');
      const third = await book('10:40');
      // The three emails go first and take longer than the tenth of a second that is left.
      gateway.slowMs = 200;
      await sender.sendDue(new Date(new Date(first.startsAt).getTime() - 100));

      expect(await outcomes(first.id)).toEqual({ email: 'sent', sms: 'skipped: too_late' });
      expect(await outcomes(second.id)).toEqual({ email: 'sent', sms: 'sent' });
      expect(await outcomes(third.id)).toEqual({ email: 'sent', sms: 'sent' });
    });

    it('writes no audit entry about the appointment, whatever becomes of the reminder', async () => {
      const sentOne = await book('10:00');
      const cancelled = await book('10:20');
      await t.prisma.appointment.update({
        where: { id: cancelled.id },
        data: { status: 'cancelled', cancelledReason: 'Asked to' },
      });
      await sender.sendDue(await whenAllAreDue());

      expect(await outcomes(sentOne.id)).toEqual({ email: 'sent', sms: 'sent' });
      expect(await outcomes(cancelled.id)).toEqual({ email: 'cancelled', sms: 'cancelled' });
      const bySystem = { actorKind: 'system', resourceType: 'appointment' };
      expect(await t.prisma.auditEvent.count({ where: bySystem })).toBe(0);
    });

    it('tries again five minutes after a failure, and gives up after three', async () => {
      const { id } = await book('10:00');
      const [email] = await reminders(id);
      const due = email!.sendAt;
      const state = async () => {
        const { status, attempts } = (await reminders(id))[0]!;
        return { status, attempts };
      };
      gateway.failures = 3;

      expect(await sender.sendDue(due)).toBe(1);
      expect(await state()).toEqual({ status: 'pending', attempts: 1 });
      // Too soon for a second try.
      expect(await sender.sendDue(new Date(due.getTime() + MINUTE))).toBe(0);
      expect(await sender.sendDue(new Date(due.getTime() + 5 * MINUTE))).toBe(1);
      expect(await state()).toEqual({ status: 'pending', attempts: 2 });
      expect(await sender.sendDue(new Date(due.getTime() + 10 * MINUTE))).toBe(1);
      expect(await state()).toEqual({ status: 'failed', attempts: 3 });

      expect(await sender.sendDue(new Date(due.getTime() + 20 * MINUTE))).toBe(0);
      expect(sent).toEqual([]);
      expect(await deliveries()).toMatchObject([
        { attempt: 1, status: 'failed', failure: 'The message provider answered 503' },
        { attempt: 2, status: 'failed' },
        { attempt: 3, status: 'failed' },
      ]);
    });

    it('sends after a failure with the same key, so the provider can tell a repeat', async () => {
      const { id } = await book('10:00');
      const [email] = await reminders(id);
      gateway.failures = 1;
      await sender.sendDue(email!.sendAt);
      await sender.sendDue(new Date(email!.sendAt.getTime() + 5 * MINUTE));

      expect(sent).toMatchObject([{ channel: 'email', key: `reminder.${email!.id}` }]);
      expect(await deliveries()).toMatchObject([
        { attempt: 1, status: 'failed' },
        { attempt: 2, status: 'sent' },
      ]);
    });

    it('sends each reminder once when two workers run at the same moment', async () => {
      // Close together, so that the last SMS is due before the first appointment begins.
      for (const time of ['10:00', '10:20', '10:40']) await book(time);
      const now = await whenAllAreDue();
      gateway.slowMs = 150;

      const handled = await Promise.all([sender.sendDue(now), sender.sendDue(now)]);

      expect(handled[0]! + handled[1]!).toBe(6);
      expect(sent.map(({ key }) => key).sort()).toEqual(
        (await reminders()).map(({ id }) => `reminder.${id}`).sort(),
      );
      expect(await deliveries()).toHaveLength(6);
    });

    it('sends for every clinic group, each to its own patient', async () => {
      const mine = await book('10:00');
      const group = await t.make.group();
      const clinic = await t.make.clinic(group, { name: 'Harbour Clinic', timeZone: CHICAGO });
      const nurse = await t.make.staff(group, [{ clinic, role: 'nurse' }]);
      const provider = await t.make.provider(nurse.staffMember);
      const type = await t.make.appointmentType(group);
      const patient = await t.make.patient(group, [clinic]);
      const theirAddress = await contacts(patient, '+1 312 555 0177');
      await consent(patient, 'email');
      const theirs = await t.make.appointment(
        { patient, clinic, provider, type },
        { startsAt: new Date(mine.startsAt) },
      );
      await publish(group.id, 'appointment.booked', {
        appointmentId: theirs.id,
        patientId: patient.id,
        clinicId: clinic.id,
        providerId: provider.id,
        startsAt: theirs.startsAt.toISOString(),
        endsAt: theirs.endsAt.toISOString(),
      });
      await t.flushEvents();
      const [email] = await reminders(mine.id);

      expect(await sender.sendDue(email!.sendAt)).toBe(2);

      const byAddress = Object.fromEntries(sent.map(({ to, body }) => [to, body]));
      expect(Object.keys(byAddress).sort()).toEqual([address, theirAddress].sort());
      expect(byAddress[theirAddress]).toContain('Harbour Clinic');
      expect(byAddress[address]).toContain(w.north.name);
      expect(await deliveries()).toMatchObject(
        expect.arrayContaining([
          expect.objectContaining({ clinicGroupId: group.id, patientId: patient.id }),
          expect.objectContaining({ clinicGroupId: w.group.id, patientId: w.patient.id }),
        ]),
      );
    });
  });
});
