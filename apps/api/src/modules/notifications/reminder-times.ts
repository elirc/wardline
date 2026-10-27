import type { MessageChannel, ReminderLead } from '@wardline/db';
import { addDays, dayBounds, toInstant } from '@wardline/time';

export interface PlannedReminder {
  channel: MessageChannel;
  lead: ReminderLead;
  sendAt: Date;
}

const DAY_BEFORE_AT = '09:00';
const SHORT_NOTICE_MS = 2 * 3_600_000;

/**
 * 09:00 on the clinic's clocks, the day before. Worked out from the calendar and not by
 * taking 24 hours off, so a clock change in between does not move it (ADR 5).
 */
export function dayBeforeAt(startsAt: Date, zone: string): Date {
  const day = addDays(startsAt.toISOString().slice(0, 10), -1);
  return (
    toInstant(day, DAY_BEFORE_AT, zone) ??
    // No zone skips nine in the morning today. If one ever does, the day's first hours do.
    new Date(dayBounds(day, zone).start.getTime() + 9 * 3_600_000)
  );
}

/** The reminders of an appointment: an email the day before, and an SMS two hours ahead. */
export function remindersFor(startsAt: Date, zone: string): PlannedReminder[] {
  return [
    { channel: 'email', lead: 'day_before', sendAt: dayBeforeAt(startsAt, zone) },
    { channel: 'sms', lead: 'two_hours', sendAt: new Date(startsAt.getTime() - SHORT_NOTICE_MS) },
  ];
}
