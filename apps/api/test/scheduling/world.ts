import { randomUUID } from 'node:crypto';
import type { StaffRole } from '@wardline/permissions';
import type { TenantContext, TestApp } from '../app';

type Made = TestApp['make'];
type Group = Awaited<ReturnType<Made['group']>>;
type Clinic = Awaited<ReturnType<Made['clinic']>>;
type Person = Awaited<ReturnType<Made['staff']>>;

export const STAFF_ROLES = ['physician', 'nurse', 'front_desk', 'billing', 'clinic_admin'] as const;

/** Signs a staff member in with the roles the test gives them. */
export function asStaff(
  person: Person,
  ...clinicRoles: { clinic: Pick<Clinic, 'id'>; role: StaffRole }[]
): TenantContext {
  return {
    clinicGroupId: person.account.clinicGroupId,
    requestId: `request-${randomUUID()}`,
    actor: {
      kind: 'staff',
      accountId: person.account.id,
      staffMemberId: person.staffMember.id,
      displayName: person.staffMember.displayName,
      clinicRoles: clinicRoles.map(({ clinic, role }) => ({ clinicId: clinic.id, role })),
    },
  };
}

export const asPatient = (group: Pick<Group, 'id'>): TenantContext => ({
  clinicGroupId: group.id,
  actor: { kind: 'patient', accountId: randomUUID(), patientId: randomUUID() },
});

export const asOperator = (group: Pick<Group, 'id'>): TenantContext => ({
  clinicGroupId: group.id,
  actor: { kind: 'operator', accountId: randomUUID() },
});

/**
 * One clinic group with two clinics. Someone holds each staff role at the north clinic, and
 * the physician there, Dr Abara, can be booked.
 */
export async function clinicGroup(make: Made) {
  const group = await make.group();
  const north = await make.clinic(group, { timeZone: 'America/Chicago' });
  const south = await make.clinic(group, { timeZone: 'America/Denver' });
  const staff = {} as Record<StaffRole, Person>;
  const callers = {} as Record<StaffRole, TenantContext>;
  for (const role of STAFF_ROLES) {
    const name = role === 'physician' ? { displayName: 'Dr Abara' } : {};
    staff[role] = await make.staff(group, [{ clinic: north, role }], name);
    callers[role] = asStaff(staff[role], { clinic: north, role });
  }
  const provider = await make.provider(staff.physician.staffMember);
  return {
    group,
    north,
    south,
    staff,
    provider,
    /** Every role in the permissions matrix, signed in to this group. */
    as: { ...callers, system_admin: asOperator(group), patient: asPatient(group) },
  };
}

export type World = Awaited<ReturnType<typeof clinicGroup>>;

/** A weekly block, as a request sends it. */
export const block = (startsLocal: string, endsLocal: string, more: object = {}) => ({
  startsLocal,
  endsLocal,
  capacity: 1,
  validFrom: '2026-01-05',
  ...more,
});
