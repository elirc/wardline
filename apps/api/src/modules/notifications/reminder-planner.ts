import type { Db } from '@wardline/db';
import type { AppointmentEvent, DomainEvent } from '@wardline/events';
import type { TenantContext } from '../../platform/context';
import { EventConsumer, OnEvent } from '../../platform/events';
import { ClinicsService } from '../clinics';
import { remindersFor } from './reminder-times';

/**
 * Keeps an appointment's reminders in step with what Scheduling says happened to it.
 *
 * Events can arrive late, twice or in any order (ADR 6), so nothing here trusts them to say
 * how things are now. A reminder of an appointment that was cancelled before its "booked"
 * event arrived is still made, and the sending job drops it when it asks Scheduling.
 */
@EventConsumer('notifications.reminders')
export class ReminderPlanner {
  constructor(private readonly clinics: ClinicsService) {}

  @OnEvent('appointment.booked')
  async booked(ctx: TenantContext, tx: Db, event: DomainEvent<'appointment.booked'>) {
    await this.plan(ctx, tx, event.payload, new Date(event.occurredAt));
  }

  /** A move is a new appointment, so the old one's reminders end and the new one gets its own. */
  @OnEvent('appointment.rescheduled')
  async rescheduled(ctx: TenantContext, tx: Db, event: DomainEvent<'appointment.rescheduled'>) {
    await this.drop(tx, event.payload.previous.appointmentId);
    await this.plan(ctx, tx, event.payload, new Date(event.occurredAt));
  }

  @OnEvent('appointment.cancelled')
  async cancelled(_ctx: TenantContext, tx: Db, event: DomainEvent<'appointment.cancelled'>) {
    await this.drop(tx, event.payload.appointmentId);
  }

  private async plan(ctx: TenantContext, tx: Db, appointment: AppointmentEvent, bookedAt: Date) {
    const { timeZone } = await this.clinics.get(ctx, appointment.clinicId);
    const reminders = remindersFor(new Date(appointment.startsAt), timeZone)
      // Booked at short notice: the moment for this reminder had passed already.
      .filter(({ sendAt }) => sendAt > bookedAt);
    await tx.reminder.createMany({
      data: reminders.map((reminder) => ({
        ...reminder,
        clinicGroupId: ctx.clinicGroupId,
        appointmentId: appointment.appointmentId,
      })),
      // A second event about the same appointment finds its reminders made.
      skipDuplicates: true,
    });
  }

  /** Reminders that were sent or dropped stay as they are. */
  private async drop(tx: Db, appointmentId: string) {
    await tx.reminder.updateMany({
      where: { appointmentId, status: 'pending' },
      data: { status: 'cancelled' },
    });
  }
}
