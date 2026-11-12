import { VisitsService } from '../../src/modules/visits';
import type { TestApp } from '../app';
import { asStaff, clinicGroup } from '../scheduling/world';
import { visitWorld } from '../visits/world';

export const CLAIMS = '/api/v1/claims';
export const CHARGES = '/api/v1/charges';

/**
 * The visit world with what billing needs. The group's price list has an office visit at
 * 125.00 and a flu vaccine at 35.00. Nora Quist is insured with Northstar Mutual, as member
 * NS-1001, on a primary policy without an end.
 */
export async function billingWorld(t: TestApp) {
  const w = await visitWorld(t);
  await t.make.serviceCode(w.group, {
    code: 'OV-20',
    description: 'Office visit, 20 minutes',
    unitPriceCents: 12_500,
  });
  await t.make.serviceCode(w.group, {
    code: 'VAC.FLU',
    description: 'Influenza vaccine, one dose',
    unitPriceCents: 3_500,
  });
  const payer = await t.make.payer(w.group, { code: 'NORTHSTAR', name: 'Northstar Mutual' });
  const policy = await t.make.policy(w.patient, payer, {
    memberNumber: 'NS-1001',
    groupNumber: 'G-7',
  });

  /**
   * A visit that Dr Abara completed and that has been billed: one office visit and two flu
   * vaccines, 195.00 in all, unless the test names other codes. `claim` is missing when the
   * test took the policy away first.
   */
  const billedVisit = async (
    serviceCodes = [
      { code: 'OV-20', quantity: 1 },
      { code: 'VAC.FLU', quantity: 2 },
    ],
  ) => {
    const { visit } = await w.openVisit();
    await t.app.get(VisitsService).complete(w.as.physician, visit.id, { version: 1, serviceCodes });
    await t.flushEvents();
    const charges = await t.prisma.charge.findMany({
      where: { visitId: visit.id },
      orderBy: { code: 'asc' },
    });
    const claim = await t.prisma.claim.findFirst({ where: { visitId: visit.id } });
    return { visit, charges, claim };
  };

  /** What the clearinghouse will do in WL-44: the claim went out and came back rejected. */
  const reject = (claimId: string) =>
    t.prisma.claim.update({
      where: { id: claimId },
      data: { status: 'rejected', submittedAt: new Date() },
    });

  /** Somebody in billing at the south clinic only, where Nora is not registered. */
  const southBilling = async () => {
    const role = { clinic: w.south, role: 'billing' as const };
    return asStaff(await t.make.staff(w.group, [role]), role);
  };

  /** Somebody in billing in another clinic group. */
  const foreignBilling = async () => (await clinicGroup(t.make)).as.billing;

  return { ...w, payer, policy, billedVisit, reject, southBilling, foreignBilling };
}

export type BillingWorld = Awaited<ReturnType<typeof billingWorld>>;
