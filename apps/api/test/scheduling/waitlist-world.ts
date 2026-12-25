import { addDays } from '@wardline/time';
import type { TenantContext, TestApp } from '../app';
import { APPOINTMENTS, asThePatient, bookingWorld } from './booking-world';

export const WAITLIST = '/api/v1/waitlist';
export const OFFERS = '/api/v1/waitlist-offers';

/**
 * The booking world with a second patient, Omar Reyes, who is registered at the north clinic
 * too. Entries are for a check-up in the week of the Monday that Dr Abara works.
 */
export async function waitlistWorld(t: TestApp, hours: { capacity?: number } = {}) {
  const w = await bookingWorld(t, hours);
  const omar = await t.make.patient(w.group, [w.north], { givenName: 'Omar', familyName: 'Reyes' });
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };

  /** The body that puts Nora on the list, or somebody else. */
  const entry = (more: object = {}) => ({
    patientId: w.patient.id,
    clinicId: w.north.id,
    typeId: w.type.id,
    earliest: w.monday,
    latest: addDays(w.monday, 6),
    ...more,
  });
  const join = async (patient: { id: string }, more: object = {}): Promise<string> => {
    const body = entry({ patientId: patient.id, ...more });
    const response = await as(w.as.front_desk).post(WAITLIST).send(body).expect(201);
    return response.body.id;
  };

  /** Somebody else's appointment at that time on the Monday, cancelled by the front desk. */
  const cancelAt = async (time: string) => {
    const other = await t.make.patient(w.group, [w.north]);
    const of = { patient: other, clinic: w.north, provider: w.provider, type: w.type };
    const { id } = await t.make.appointment(of, { startsAt: new Date(w.at(time)) });
    await as(w.as.front_desk)
      .post(`${APPOINTMENTS}/${id}/cancel`)
      .send({ version: 1, reason: 'Cannot come' })
      .expect(200);
    await t.flushEvents();
  };

  return {
    ...w,
    omar,
    asOmar: asThePatient(omar),
    caller: () => caller,
    by: as,
    entry,
    join,
    cancelAt,
    offers: () =>
      t.prisma.waitlistOffer.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    /** The offer that waits for this entry's answer. */
    openOffer: (entryId: string) =>
      t.prisma.waitlistOffer.findFirstOrThrow({ where: { entryId, status: 'offered' } }),
  };
}

export type WaitlistWorld = Awaited<ReturnType<typeof waitlistWorld>>;
