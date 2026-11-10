import type { DraftOrder } from '@wardline/contracts';
import type { TenantContext, TestApp } from '../app';
import { asThePatient } from '../scheduling/booking-world';
import { asStaff, clinicGroup } from '../scheduling/world';

export const ORDERS = '/api/v1/orders';

/** Bodies as a screen sends them. The names are invented, and nothing reads them. */
export const PILLS: DraftOrder = {
  kind: 'prescription',
  items: [
    {
      medication: 'Test medication A',
      directions: 'As typed in a test',
      quantity: 'One box',
      refills: 'None',
    },
  ],
};
export const BLOOD = {
  kind: 'lab',
  items: [{ test: 'Test panel A' }, { test: 'Test panel B', note: 'Typed beside the second' }],
};

/**
 * The scheduling world with a visit in it. Nora Quist is registered at the north clinic and is
 * being seen there by Dr Abara: her appointment is checked in, and its visit is open.
 */
export async function ordersWorld(t: TestApp) {
  const w = await clinicGroup(t.make);
  const patient = await t.make.patient(w.group, [w.north], {
    givenName: 'Nora',
    familyName: 'Quist',
  });
  const type = await t.make.appointmentType(w.group);
  const of = { patient, clinic: w.north, provider: w.provider, type };
  const seenNow = { startsAt: new Date(Date.now() - 600_000), status: 'checked_in' as const };
  const visit = await t.make.visit(await t.make.appointment(of, seenNow));

  return {
    ...w,
    patient,
    visit,
    /** Every role in the permissions matrix. The patient is Nora. */
    as: { ...w.as, patient: asThePatient(patient) },
    /** A physician of the south clinic only. Nora is registered there as well, if the test says so. */
    southPhysician: async ({ registered = false } = {}): Promise<TenantContext> => {
      if (registered) {
        await t.prisma.patientClinic.create({
          data: { clinicGroupId: w.group.id, patientId: patient.id, clinicId: w.south.id },
        });
      }
      const role = { clinic: w.south, role: 'physician' as const };
      return asStaff(await t.make.staff(w.group, [role]), role);
    },
    /** Dr Abara has completed the visit. */
    completeVisit: () =>
      t.prisma.visit.update({
        where: { id: visit.id },
        data: { status: 'completed', completedAt: new Date() },
      }),
  };
}

export type OrdersWorld = Awaited<ReturnType<typeof ordersWorld>>;
