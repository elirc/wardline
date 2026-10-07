import type { Prisma } from '../src';
import { personName, phoneNumber, streetAddress } from './names';
import type { Random } from './random';
import type { GroupShape } from './shape';

/** Rows per table. The keys are in an order that satisfies the foreign keys. */
export interface Rows {
  clinicGroup: Prisma.ClinicGroupCreateManyInput[];
  clinic: Prisma.ClinicCreateManyInput[];
  account: Prisma.AccountCreateManyInput[];
  staffMember: Prisma.StaffMemberCreateManyInput[];
  staffAssignment: Prisma.StaffAssignmentCreateManyInput[];
}

export const emptyRows = (): Rows => ({
  clinicGroup: [],
  clinic: [],
  account: [],
  staffMember: [],
  staffAssignment: [],
});

const STAFF_SINCE = new Date('2026-01-01');

/** `example.com` and everything under it is reserved, so no message can reach a real person. */
export const emailOf = (login: string, group: Pick<GroupShape, 'slug'>) =>
  `${login}@${group.slug}.example.com`;

/**
 * Everything one clinic group owns. It reads nothing from the database and draws only from
 * `random`, so the same shape and seed give the same rows, IDs included.
 */
export function buildGroup(shape: GroupShape, random: Random, passwordHash: string): Rows {
  const rows = emptyRows();
  const clinicGroupId = random.uuid();
  rows.clinicGroup.push({ id: clinicGroupId, slug: shape.slug, name: shape.name });

  const places = random.fork('clinics');
  const clinicIds = shape.clinics.map((clinic) => {
    const id = places.uuid();
    const { areaCode, ...columns } = clinic;
    rows.clinic.push({
      id,
      clinicGroupId,
      ...columns,
      phone: phoneNumber(places, areaCode),
      addressLine: streetAddress(places),
    });
    return id;
  });

  const account = (people: Random, kind: 'staff' | 'operator', login: string) => {
    const id = people.uuid();
    rows.account.push({
      id,
      clinicGroupId,
      kind,
      email: emailOf(login, shape),
      passwordHash,
      status: 'active',
    });
    return id;
  };

  const staff = random.fork('staff');
  for (const person of shape.staff) {
    const name = personName(staff);
    const staffMemberId = staff.uuid();
    const treats = person.roles.some(({ role }) => role === 'physician');
    rows.staffMember.push({
      id: staffMemberId,
      clinicGroupId,
      accountId: account(staff, 'staff', person.login),
      ...name,
      displayName: treats ? `Dr ${name.familyName}` : `${name.givenName} ${name.familyName}`,
    });
    for (const { clinic, role } of person.roles) {
      const clinicId = clinicIds[clinic];
      if (!clinicId) throw new Error(`${shape.slug} has no clinic ${clinic} for ${person.login}`);
      rows.staffAssignment.push({
        id: staff.uuid(),
        clinicGroupId,
        staffMemberId,
        clinicId,
        role,
        startsOn: STAFF_SINCE,
      });
    }
  }

  const operators = random.fork('operators');
  for (const login of shape.operators ?? []) account(operators, 'operator', login);

  return rows;
}
