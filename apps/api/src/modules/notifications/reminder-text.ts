import type { MessageChannel } from '@wardline/db';
import { formatAtClinic } from '@wardline/time';
import type { OutgoingMessage } from '../../platform/messages';

// Intl puts a narrow no-break space before "PM". One such character turns a whole SMS into
// the two-byte alphabet, which halves how much fits in it.
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

/**
 * What a reminder says: the clinic, the date and the time on the clinic's clocks. Never what
 * the appointment is for or who it is with, because a phone shows messages to whoever is near.
 */
export function reminderText(
  channel: MessageChannel,
  appointment: { clinicName: string; startsAt: Date; timeZone: string },
): Pick<OutgoingMessage, 'subject' | 'body'> {
  const { clinicName, startsAt, timeZone } = appointment;
  const date = plain(formatAtClinic(startsAt, timeZone, { dateStyle: 'full' }));
  const time = plain(formatAtClinic(startsAt, timeZone, { timeStyle: 'short' }));
  if (channel === 'sms') {
    return { body: `${clinicName}: you have an appointment on ${date} at ${time}.` };
  }
  return {
    subject: `Your appointment at ${clinicName}`,
    body: `You have an appointment at ${clinicName} on ${date} at ${time}.\n\nTo move or cancel it, sign in to the patient portal or call the clinic.`,
  };
}
