import { grantFor, type Grant, type Permission } from '@wardline/permissions';
import { subjectOf, type TenantContext } from '../../platform/context';

const WHOLE_GROUP: Grant = { group: true, clinicIds: [], ownClinicIds: [], own: false };

/** How far a permission reaches for the caller. Jobs act for the whole clinic group. */
export function grantOf(ctx: TenantContext, permission: Permission): Grant {
  const subject = subjectOf(ctx.actor);
  return subject ? grantFor(subject, permission) : WHOLE_GROUP;
}

export const reaches = (grant: Grant, clinicId: string) =>
  grant.group || grant.clinicIds.includes(clinicId);
