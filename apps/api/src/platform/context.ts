import type { ClinicRole, ServiceClientPermission, Subject } from '@wardline/permissions';

interface ActorBase {
  accountId: string;
}

/** Who is asking. Roles come from the database on each request, never from the cookie. */
export type Actor =
  | (ActorBase & {
      kind: 'staff';
      staffMemberId: string;
      displayName: string;
      clinicRoles: readonly ClinicRole[];
    })
  | (ActorBase & { kind: 'patient'; patientId: string })
  | (ActorBase & { kind: 'operator' })
  | { kind: 'service'; clientId: string; permissions: readonly ServiceClientPermission[] }
  | { kind: 'system'; job: string };

/**
 * Passed as the first argument to every service method. It says which clinic group the work
 * belongs to and who asked for it.
 */
export interface TenantContext {
  clinicGroupId: string;
  actor: Actor;
  requestId?: string;
  sessionId?: string;
}

/** The context for work that no person asked for, such as a scheduled job. */
export function systemContext(clinicGroupId: string, job: string): TenantContext {
  return { clinicGroupId, actor: { kind: 'system', job } };
}

/** The part of an actor that the permission table understands. Jobs are not in the table. */
export function subjectOf(actor: Actor): Subject | null {
  switch (actor.kind) {
    case 'staff':
      return { kind: 'staff', clinicRoles: actor.clinicRoles };
    case 'service':
      return { kind: 'service', permissions: actor.permissions };
    case 'patient':
    case 'operator':
      return { kind: actor.kind };
    case 'system':
      return null;
  }
}
