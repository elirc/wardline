import type { StaffRole } from '@wardline/db';
import { startApp, type TenantContext, type TestApp } from '../app';

export const STAFF_ROLES = ['physician', 'nurse', 'front_desk', 'billing', 'clinic_admin'] as const;

const callers = new Map<string, TenantContext>();

/** Starts the application with sign-in replaced by a header that names one of our callers. */
export function startAppWithCallers() {
  return startApp({
    authenticate: async (request) => callers.get(String(request.headers['x-caller'])) ?? null,
  });
}

/** The header value that makes a request come from this caller. */
function register(ctx: TenantContext): string {
  const key = `caller-${callers.size + 1}`;
  callers.set(key, ctx);
  return key;
}

const uuid = (n: number) => `0197a5b0-0000-7000-8000-${String(n).padStart(12, '0')}`;

/**
 * Two clinic groups. Ours has a clinic in Chicago and one in Auckland, where the date is
 * usually a day ahead. Theirs has one clinic, and must never notice ours.
 */
export async function buildWorld(t: TestApp) {
  const [ours, theirs] = [await t.make.group(), await t.make.group()];
  const north = await t.make.clinic(ours, { name: 'North', timeZone: 'America/Chicago' });
  const south = await t.make.clinic(ours, { name: 'South', timeZone: 'Pacific/Auckland' });
  const far = await t.make.clinic(theirs, { name: 'Far', timeZone: 'America/Denver' });

  const person = async (
    group: { id: string },
    roles: { clinic: { id: string }; role: StaffRole }[],
  ) => {
    const { account, staffMember } = await t.make.staff(group, roles);
    const ctx: TenantContext = {
      clinicGroupId: group.id,
      actor: {
        kind: 'staff',
        accountId: account.id,
        staffMemberId: staffMember.id,
        displayName: staffMember.displayName,
        clinicRoles: roles.map(({ clinic, role }) => ({ clinicId: clinic.id, role })),
      },
    };
    return { id: staffMember.id, account, key: register(ctx) };
  };
  const other = (ctx: TenantContext) => ({ key: register(ctx) });
  const at = (clinic: { id: string }, role: StaffRole) => ({ clinic, role });

  return {
    ours,
    theirs,
    north,
    south,
    far,
    person,
    physician: await person(ours, [at(north, 'physician')]),
    nurse: await person(ours, [at(north, 'nurse')]),
    front_desk: await person(ours, [at(north, 'front_desk')]),
    billing: await person(ours, [at(north, 'billing')]),
    northAdmin: await person(ours, [at(north, 'clinic_admin')]),
    southAdmin: await person(ours, [at(south, 'clinic_admin')]),
    bothAdmin: await person(ours, [at(north, 'clinic_admin'), at(south, 'clinic_admin')]),
    southNurse: await person(ours, [at(south, 'nurse')]),
    operator: other({ clinicGroupId: ours.id, actor: { kind: 'operator', accountId: uuid(1) } }),
    patient: other({
      clinicGroupId: ours.id,
      actor: { kind: 'patient', accountId: uuid(2), patientId: uuid(3) },
    }),
    service: other({
      clinicGroupId: ours.id,
      actor: { kind: 'service', clientId: 'reports', permissions: ['clinic:read'] },
    }),
    farAdmin: await person(theirs, [at(far, 'clinic_admin')]),
    farOperator: other({
      clinicGroupId: theirs.id,
      actor: { kind: 'operator', accountId: uuid(4) },
    }),
  };
}

export type World = Awaited<ReturnType<typeof buildWorld>>;

/** Everyone who can be asked to make a request, by the name the tests use for them. */
export const CALLERS = [
  'physician',
  'nurse',
  'front_desk',
  'billing',
  'northAdmin',
  'southAdmin',
  'bothAdmin',
  'operator',
  'patient',
  'service',
  'farAdmin',
  'farOperator',
] as const;
export type Caller = (typeof CALLERS)[number];
