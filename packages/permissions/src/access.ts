import {
  POLICY,
  SERVICE_CLIENT_PERMISSIONS,
  type Permission,
  type Role,
  type ServiceClientPermission,
  type StaffRole,
} from './policy';

export interface ClinicRole {
  clinicId: string;
  role: StaffRole;
}

/** Whoever is asking, reduced to what the policy needs to know. */
export type Subject =
  | { kind: 'staff'; clinicRoles: readonly ClinicRole[] }
  | { kind: 'operator' }
  | { kind: 'patient' }
  | { kind: 'service'; permissions: readonly ServiceClientPermission[] };

/** How far a permission reaches for one subject. */
export interface Grant {
  group: boolean;
  clinicIds: readonly string[];
  /** Clinics where the subject may act only on rows they own. */
  ownClinicIds: readonly string[];
  /** A patient acting on their own record. */
  own: boolean;
}

const NOTHING: Grant = { group: false, clinicIds: [], ownClinicIds: [], own: false };

function reachOf(role: Role, permission: Permission) {
  return POLICY[permission].reach[role];
}

function isForKeys(permission: Permission): permission is ServiceClientPermission {
  return (SERVICE_CLIENT_PERMISSIONS as readonly Permission[]).includes(permission);
}

/** What a subject may do with a permission. Whatever the policy does not list is refused. */
export function grantFor(subject: Subject, permission: Permission): Grant {
  switch (subject.kind) {
    case 'operator':
      return { ...NOTHING, group: reachOf('system_admin', permission) === 'group' };
    case 'patient': {
      const reach = reachOf('patient', permission);
      return { ...NOTHING, group: reach === 'group', own: reach === 'own' };
    }
    case 'service':
      // Checked here too, so one bad row in service_clients cannot open patient records.
      return {
        ...NOTHING,
        group: isForKeys(permission) && subject.permissions.includes(permission),
      };
    case 'staff': {
      const clinicIds = new Set<string>();
      const ownClinicIds = new Set<string>();
      let group = false;
      for (const { clinicId, role } of subject.clinicRoles) {
        const reach = reachOf(role, permission);
        if (reach === 'group') group = true;
        if (reach === 'clinic') clinicIds.add(clinicId);
        if (reach === 'own') ownClinicIds.add(clinicId);
      }
      return { ...NOTHING, group, clinicIds: [...clinicIds], ownClinicIds: [...ownClinicIds] };
    }
  }
}

/** Whether a subject may use a permission anywhere at all. The row still has to be checked. */
export function canAnywhere(subject: Subject, permission: Permission): boolean {
  const grant = grantFor(subject, permission);
  return grant.group || grant.own || grant.clinicIds.length > 0 || grant.ownClinicIds.length > 0;
}

export function canAtClinic(subject: Subject, permission: Permission, clinicId: string): boolean {
  const grant = grantFor(subject, permission);
  return grant.group || grant.clinicIds.includes(clinicId);
}
