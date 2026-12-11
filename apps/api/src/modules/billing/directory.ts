import type { Db } from '@wardline/db';
import type { LocalDate } from '@wardline/time';
import { notFound } from '../../platform/problem';

// What Billing reads from tables that are not its own: a clinic's time zone, which is
// Clinics', and the cover a claim is sent to, which is Records'. Every such read is in this
// file and nowhere else in the module, as in Scheduling. The zone becomes a call to the
// clinics service once that offers it (#27).

/** The clinic's IANA time zone. Fails with 404 for an unknown clinic. */
export async function zoneOf(db: Db, clinicId: string): Promise<string> {
  const clinic = await db.clinic.findFirst({ where: { id: clinicId }, select: { timeZone: true } });
  if (!clinic) throw notFound('clinic');
  return clinic.timeZone;
}

/**
 * The IANA time zones of these clinics, or of every clinic in the group, in the order of
 * their IDs. Unknown clinics are left out.
 */
export function zonesOf(db: Db, clinicIds?: readonly string[]) {
  return db.clinic.findMany({
    where: clinicIds && { id: { in: [...clinicIds] } },
    select: { id: true, timeZone: true },
    orderBy: { id: 'asc' },
  });
}

/** What a claim carries of the policy it is sent to. */
export interface Cover {
  policyId: string;
  payerCode: string;
  payerName: string;
  memberNumber: string;
  groupNumber: string | null;
}

/**
 * The patient's primary policy on one day, with its payer, or nothing. A claim goes to the
 * primary policy alone: somebody who has only a secondary one that day has no cover here.
 *
 * `date` is the local date of the visit at its clinic. A policy counts on its first and on
 * its last day.
 */
export async function primaryCoverOn(
  db: Db,
  patientId: string,
  date: LocalDate,
): Promise<Cover | null> {
  // Prisma carries a `date` as midnight UTC.
  const day = new Date(`${date}T00:00:00Z`);
  const policy = await db.insurancePolicy.findFirst({
    where: {
      patientId,
      priority: 'primary',
      validFrom: { lte: day },
      OR: [{ validTo: null }, { validTo: { gte: day } }],
    },
    // Records lets one primary policy cover a day. Should the table ever hold two, the answer
    // is still the same every time: the one that began last.
    orderBy: [{ validFrom: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      memberNumber: true,
      groupNumber: true,
      payer: { select: { code: true, name: true } },
    },
  });
  if (!policy) return null;
  const { id, memberNumber, groupNumber, payer } = policy;
  return { policyId: id, payerCode: payer.code, payerName: payer.name, memberNumber, groupNumber };
}
