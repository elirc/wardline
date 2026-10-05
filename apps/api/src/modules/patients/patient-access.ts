import { Injectable } from '@nestjs/common';
import type { Db } from '@wardline/db';
import { grantFor, type Permission } from '@wardline/permissions';
import { AuditService, type AuditEntry } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import { forbidden, notFound } from '../../platform/problem';

/** Why somebody may do something to one patient. */
export type PatientAccessBasis =
  /** They hold a role that allows it at a clinic where the patient is registered. */
  | 'clinic'
  /** Their role allows it anywhere in the clinic group. */
  | 'group'
  /** It is the patient's own record. */
  | 'own'
  /** A job or an event consumer, which acts for the system. */
  | 'system';

/** The answer to "may this person do this to this patient?" when it is yes. */
export interface PatientGrant {
  patientId: string;
  basis: PatientAccessBasis;
  /** The clinic the access applies through. Missing unless the basis is `clinic`. */
  clinicId?: string;
  /** Spread this into the audit entry for whatever is done under the grant. */
  audit: Pick<AuditEntry, 'patientId' | 'clinicId' | 'breakGlassGrantId'>;
  /**
   * Whether the same person may also use another permission on this patient, such as the one
   * for a field group. It records nothing, so use it to decide what to show, not to refuse.
   */
  allows(permission: Permission): boolean;
}

/** What the rules need to know about a patient. Loaded once for each call to `require`. */
interface PatientFacts {
  id: string;
  /** In the order the patient was registered at them. */
  clinicIds: string[];
}

type Decision = Pick<PatientGrant, 'basis' | 'clinicId'>;

/**
 * The row check of ADR 3 for patient data. Every domain that touches a patient calls
 * `require` first, with the permission of its own route.
 */
@Injectable()
export class PatientAccess {
  constructor(private readonly audit: AuditService) {}

  /**
   * Returns how the caller may use `permission` on this patient, or refuses. A patient outside
   * the caller's clinic group is the same 404 as no patient at all. Anything else that is not
   * allowed is a 403. Both are recorded in the caller's group, and stay recorded when the
   * caller's transaction rolls back. Pass the transaction the work runs in.
   */
  async require(
    ctx: TenantContext,
    tx: Db,
    patientId: string,
    permission: Permission,
  ): Promise<PatientGrant> {
    const facts = await this.factsAbout(ctx, tx, patientId);
    const decision = facts && decide(ctx, facts, permission);
    if (!facts || !decision) {
      await this.audit.recordAlways(ctx, tx, {
        action: permission,
        resourceType: 'patient',
        resourceId: patientId,
        // An ID that found nothing here is not recorded as a patient: it may be a patient of
        // another group, or nobody.
        ...(facts && { patientId }),
        outcome: 'denied',
      });
      throw facts ? forbidden() : notFound('patient');
    }
    return {
      patientId,
      ...decision,
      audit: { patientId, ...(decision.clinicId && { clinicId: decision.clinicId }) },
      allows: (other) => decide(ctx, facts, other) !== null,
    };
  }

  private async factsAbout(
    ctx: TenantContext,
    tx: Db,
    patientId: string,
  ): Promise<PatientFacts | null> {
    // The group is named here and not left to `tx`, which a job may have opened for every group.
    const patient = await tx.patient.findFirst({
      where: { id: patientId, clinicGroupId: ctx.clinicGroupId },
      select: { id: true, clinics: { select: { clinicId: true }, orderBy: { id: 'asc' } } },
    });
    return patient && { id: patient.id, clinicIds: patient.clinics.map((row) => row.clinicId) };
  }
}

/** The rules themselves. They read nothing, so one set of facts answers several questions. */
function decide(
  { actor }: TenantContext,
  patient: PatientFacts,
  permission: Permission,
): Decision | null {
  if (actor.kind === 'system') return { basis: 'system' };
  const subject = subjectOf(actor);
  if (!subject) return null;
  const grant = grantFor(subject, permission);

  if (actor.kind === 'patient') {
    return (grant.own || grant.group) && actor.patientId === patient.id ? { basis: 'own' } : null;
  }

  // For staff, `own` means rows they wrote, such as a visit note. Whether this patient is
  // theirs to work with is still the clinic question, and the owning service checks authorship.
  const reachable = new Set([...grant.clinicIds, ...grant.ownClinicIds]);
  // Restricted patients (sprint 4): narrow `reachable` to the care team's clinics for the
  // clinical permissions before this line.
  const clinicId = patient.clinicIds.find((id) => reachable.has(id));
  if (clinicId) return { basis: 'clinic', clinicId };
  if (grant.group) return { basis: 'group' };

  // Sprint 4 adds the two ways past the clinic rule here, in this order: the patient's
  // group-sharing consent, for physicians and nurses, then an open break-glass grant where
  // the policy marks the permission `breakGlass`. The second also sets `breakGlassGrantId`
  // in the grant's audit fields. Both need their facts loaded in `factsAbout`.
  return null;
}
