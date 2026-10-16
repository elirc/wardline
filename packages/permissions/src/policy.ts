/** The seven roles, in the order the permissions matrix lists them. */
export const ROLES = [
  'physician',
  'nurse',
  'front_desk',
  'billing',
  'clinic_admin',
  'system_admin',
  'patient',
] as const;
export type Role = (typeof ROLES)[number];
/** Roles that a person holds at a clinic. */
export type StaffRole = Exclude<Role, 'system_admin' | 'patient'>;
export const STAFF_ROLES = [
  'physician',
  'nurse',
  'front_desk',
  'billing',
  'clinic_admin',
] as const satisfies readonly StaffRole[];

export type Reach = 'clinic' | 'group' | 'own' | 'none';

export interface Rule {
  reach: Readonly<Record<Role, Reach>>;
  /** Whether an open break-glass grant extends this permission. */
  breakGlass: boolean;
}

const C = 'clinic';
const G = 'group';
const O = 'own';
const _ = 'none';

function rule(...cells: [Reach, Reach, Reach, Reach, Reach, Reach, Reach]): Rule {
  const [physician, nurse, front_desk, billing, clinic_admin, system_admin, patient] = cells;
  return {
    reach: { physician, nurse, front_desk, billing, clinic_admin, system_admin, patient },
    breakGlass: false,
  };
}

const withBreakGlass = (base: Rule): Rule => ({ ...base, breakGlass: true });

/**
 * Who may do what. This is docs/permissions-matrix.md in code, and a test compares the two.
 * Columns: physician, nurse, front desk, billing, clinic admin, system admin, patient.
 */
export const POLICY = {
  'patient:search': rule(G, G, G, C, C, _, _),
  'patient:create': rule(_, _, C, _, _, _, _),
  'patient:read': withBreakGlass(rule(C, C, C, C, C, _, O)),
  'patient:update': rule(_, _, C, _, _, _, _),
  'patient:restrict': rule(_, _, _, _, C, _, _),
  'patient.contact:read': withBreakGlass(rule(C, C, C, C, C, _, O)),
  'patient.contact:update': rule(_, _, C, _, _, _, O),
  'patient.demographics:read': withBreakGlass(rule(C, C, C, _, _, _, O)),
  'patient.demographics:update': rule(_, C, C, _, _, _, _),
  'patient.insurance:read': rule(_, _, C, C, _, _, O),
  'patient.insurance:update': rule(_, _, C, C, _, _, _),
  'patient.allergies:read': withBreakGlass(rule(C, C, _, _, _, _, _)),
  'patient.allergies:update': rule(C, C, _, _, _, _, _),
  'patient.history:read': withBreakGlass(rule(C, C, C, C, C, _, _)),

  'visit:read': withBreakGlass(rule(C, C, C, C, C, _, O)),
  'visit:open': rule(C, C, _, _, _, _, _),
  'visit:complete': rule(C, _, _, _, _, _, _),
  'visit-note:read': withBreakGlass(rule(C, C, _, _, _, _, _)),
  'visit-note:create': rule(C, C, _, _, _, _, _),
  'visit-note:update': rule(O, O, _, _, _, _, _),
  'visit-note:sign': rule(O, O, _, _, _, _, _),
  'attachment:read': withBreakGlass(rule(C, C, _, _, _, _, _)),
  'attachment:create': rule(C, C, _, _, _, _, _),
  'attachment:void': rule(O, O, _, _, _, _, _),

  'order:read': withBreakGlass(rule(C, C, _, _, _, _, _)),
  'order:draft': rule(C, C, _, _, _, _, _),
  'order:sign': rule(C, _, _, _, _, _, _),
  'order:cancel': rule(C, _, _, _, _, _, _),
  'lab-result:read': withBreakGlass(rule(C, C, _, _, _, _, O)),
  'lab-result:release': rule(C, _, _, _, _, _, _),

  'availability:read': rule(C, C, C, _, C, _, G),
  'availability:update': rule(O, _, _, _, C, _, _),
  'appointment:read': rule(C, C, C, C, C, _, O),
  'appointment:book': rule(C, C, C, _, _, _, O),
  'appointment:reschedule': rule(C, C, C, _, _, _, O),
  'appointment:cancel': rule(C, C, C, _, _, _, O),
  'appointment:check-in': rule(_, C, C, _, _, _, _),
  'waitlist:manage': rule(_, C, C, _, _, _, O),
  'appointment-type:manage': rule(_, _, _, _, C, _, _),
  'provider:manage': rule(_, _, _, _, C, _, _),

  'charge:read': rule(_, _, _, C, C, _, _),
  'charge:update': rule(_, _, _, C, _, _, _),
  'claim:read': rule(_, _, _, C, C, _, _),
  'claim:submit': rule(_, _, _, C, _, _, _),
  'statement:read': rule(_, _, C, C, C, _, O),
  'statement:issue': rule(_, _, _, C, _, _, _),
  'payment:take': rule(_, _, C, C, _, _, O),
  'payment:refund': rule(_, _, _, C, _, _, _),

  'message:read': rule(C, C, _, _, _, _, O),
  'message:send': rule(C, C, _, _, _, _, O),
  'consent:read': withBreakGlass(rule(C, C, C, _, C, _, O)),
  'consent:record': rule(_, C, C, _, _, _, O),
  'break-glass:open': rule(G, G, _, _, _, _, _),
  'break-glass:review': rule(_, _, _, _, C, _, _),
  'audit-event:search': rule(_, _, _, _, C, G, _),

  'clinic:read': rule(G, G, G, G, G, G, G),
  'clinic:update': rule(_, _, _, _, C, G, _),
  'clinic.time-zone:update': rule(_, _, _, _, _, G, _),
  'staff:read': rule(C, C, C, C, C, G, _),
  'staff:manage': rule(_, _, _, _, C, G, _),
  'service-client:manage': rule(_, _, _, _, _, G, _),
  'partner-connection:manage': rule(_, _, _, _, _, G, _),
  'report.operations:read': rule(_, _, _, _, C, _, _),
  'report.claims-ageing:read': rule(_, _, _, C, C, _, _),
} as const satisfies Record<string, Rule>;

export type Permission = keyof typeof POLICY;
export const PERMISSIONS = Object.keys(POLICY) as Permission[];

/** The only permissions an API key can carry. */
export const SERVICE_CLIENT_PERMISSIONS = [
  'availability:read',
  'clinic:read',
  'report.operations:read',
  'report.claims-ageing:read',
] as const satisfies readonly Permission[];
export type ServiceClientPermission = (typeof SERVICE_CLIENT_PERMISSIONS)[number];
