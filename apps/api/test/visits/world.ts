import type { AppointmentStatus } from '@wardline/contracts';
import type { TestApp } from '../app';
import { bookingWorld } from '../scheduling/booking-world';

export const VISITS = '/api/v1/visits';
/** What the physician wrote. No visit route may show it. */
export const NOTE_TEXT = 'Wrote this about the visit';

/**
 * The booking world on the day itself: Nora Quist has appointments with Dr Abara at the
 * north clinic that began an hour ago.
 */
export async function visitWorld(t: TestApp) {
  const w = await bookingWorld(t);
  const of = { patient: w.patient, clinic: w.north, provider: w.provider, type: w.type };

  /** One of Nora's appointments, checked in unless the test says otherwise. */
  const appointment = (status: AppointmentStatus = 'checked_in') =>
    t.make.appointment(of, { startsAt: new Date(Date.now() - 3_600_000), status });

  /** An open visit. The physician has signed a note on it, unless the test wants a draft or none. */
  const openVisit = async (note: 'signed' | 'draft' | 'none' = 'signed') => {
    const checkedIn = await appointment();
    const visit = await t.make.visit(checkedIn);
    if (note !== 'none') {
      await t.make.visitNote(visit, w.staff.physician.account, { status: note, body: NOTE_TEXT });
    }
    return { appointment: checkedIn, visit };
  };

  return { ...w, appointment, openVisit };
}

export type VisitWorld = Awaited<ReturnType<typeof visitWorld>>;
