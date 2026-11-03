import { randomUUID } from 'node:crypto';
import type { Clinic, StaffRole } from '@wardline/db';
import type { Role } from '@wardline/permissions';
import type { TenantContext, TestApp } from '../app';

/**
 * Two clinic groups. Ours has the clinics North and South, and three patients named Ada. The
 * other group has Ada Babbage, who must never appear.
 */
export async function makeWorld(t: TestApp) {
  const [group, otherGroup] = [await t.make.group(), await t.make.group()];
  const north = await t.make.clinic(group, { name: 'North' });
  const south = await t.make.clinic(group, { name: 'South' });
  const elsewhere = await t.make.clinic(otherGroup, { name: 'Elsewhere' });

  const ada = { givenName: 'Ada', dateOfBirth: new Date('1985-12-10') };
  const lovelace = await t.make.patient(group, [north], {
    ...ada,
    familyName: 'Lovelace',
    preferredName: 'Countess',
    sex: 'female',
    language: 'en',
  });
  const byron = await t.make.patient(group, [south], { ...ada, familyName: 'Byron' });
  const both = await t.make.patient(group, [south, north], { ...ada, familyName: 'King' });
  const foreign = await t.make.patient(otherGroup, [elsewhere], { ...ada, familyName: 'Babbage' });

  /** Somebody with one role at one clinic, or with several. */
  const staff = (role: StaffRole, clinic: Pick<Clinic, 'id'> = north): TenantContext => ({
    clinicGroupId: group.id,
    requestId: `request-by-${role}`,
    actor: {
      kind: 'staff',
      accountId: randomUUID(),
      staffMemberId: randomUUID(),
      displayName: 'Test Person',
      clinicRoles: [{ clinicId: clinic.id, role }],
    },
  });
  const portal = (patient: { id: string }): TenantContext => ({
    clinicGroupId: group.id,
    actor: { kind: 'patient', accountId: randomUUID(), patientId: patient.id },
  });
  const operator = (): TenantContext => ({
    clinicGroupId: group.id,
    actor: { kind: 'operator', accountId: randomUUID() },
  });
  /** Any of the seven roles, placed where it is closest to Lovelace: at North, or as herself. */
  const as = (role: Role): TenantContext => {
    if (role === 'system_admin') return operator();
    return role === 'patient' ? portal(lovelace) : staff(role);
  };

  return {
    group,
    otherGroup,
    north,
    south,
    lovelace,
    byron,
    both,
    foreign,
    staff,
    portal,
    operator,
    as,
  };
}

export type World = Awaited<ReturnType<typeof makeWorld>>;
