import { Injectable } from '@nestjs/common';
import type { Db } from '@wardline/db';
import { grantFor, POLICY, type Permission } from '@wardline/permissions';
import { AuditService, type AuditEntry } from '../../platform/audit';
import { subjectOf, type Actor, type TenantContext } from '../../platform/context';
import { forbidden, notFound } from '../../platform/problem';
import { BreakGlassService, ConsentService } from '../privacy';

/** Why somebody may do something to one patient. */
export type PatientAccessBasis =
  /** They hold a role that allows it at a clinic where the patient is registered. */
  | 'clinic'
  /** Their role allows it anywhere in the clinic group. */
  | 'group'
  /** It is the patient's own record. */
  | 'own'
  /** A job or an event consumer, which acts for the system. */
  | 'system'
  /** The patient agreed to share the record with clinicians of the whole clinic group. */
  | 'sharing'
  /** The person holds an open break-glass grant for this patient. Reading only. */
  | 'break-glass';

/** The answer to "may this person do this to this patient?" when it is yes. */
export interface PatientGrant<P extends Permission = Permission> {
  patientId: string;
  /**
   * What was asked. Services that take a grant name the permission they need, so the answer
   * to a different question does not compile.
   */
  permission: P;
  basis: PatientAccessBasis;
  /** The clinic the access applies through. Missing unless the basis is `clinic`. */
  clinicId?: string;
  /** Every clinic where the patient is registered, in the order they were registered. */
  clinicIds: readonly string[];
  /**
   * Spread this into the audit entry for whatever is done under the grant. A read by somebody
   * who holds an open break-glass grant carries its ID even when this permission did not need
   * it, because `allows` may show more of the record under the same grant. The same goes for
   * the patient's consent to share and its ID.
   */
  audit: Pick<AuditEntry, 'patientId' | 'clinicId' | 'breakGlassGrantId' | 'consentId'>;
  /**
   * Whether the same person may also use another permission on this patient, such as the one
   * for a field group. It records nothing, so use it to decide what to show, not to refuse.
   */
  allows(permission: Permission): boolean;
  /** Like `allows`, and says why. Empty when the answer is no. */
  basisFor(permission: Permission): PatientAccessBasis | null;
}

/** What the rules need to know about a patient. Loaded once for each call to `require`. */
interface PatientFacts {
  id: string;
  /** In the order the patient was registered at them. */
  clinicIds: string[];
  /** The record is restricted and the caller is not on the care team. */
  clinicalPartsClosed: boolean;
  /** The patient's consent to share the record across the group, while it is in force. */
  sharingConsentId: string | null;
  /** The caller's open break-glass grant for this patient. */
  grantId: string | null;
}

/** Nothing that widens or narrows the clinic rule. True for most callers of most patients. */
const PLAIN = { clinicalPartsClosed: false, sharingConsentId: null, grantId: null };

/**
 * What a restricted record closes to everyone outside the care team: notes, attachments,
 * allergies, orders and results (docs/permissions-matrix.md). Every permission on these.
 */
const CLINICAL_PARTS = ['visit-note', 'attachment', 'patient.allergies', 'order', 'lab-result'];
const isClinical = (permission: Permission) =>
  CLINICAL_PARTS.includes(permission.slice(0, permission.indexOf(':')));

type Staff = Extract<Actor, { kind: 'staff' }>;

/** The roles that sharing consent and break-glass are for. */
const asClinician = (actor: Staff) =>
  actor.clinicRoles.filter(({ role }) => role === 'physician' || role === 'nurse');

type Decision = Pick<PatientGrant, 'basis' | 'clinicId'>;

/**
 * The row check of ADR 3 for patient data. Every domain that touches a patient calls
 * `require` first, with the permission of its own route.
 */
@Injectable()
export class PatientAccess {
  constructor(
    private readonly audit: AuditService,
    private readonly consents: ConsentService,
    private readonly breakGlass: BreakGlassService,
  ) {}

  /**
   * Returns how the caller may use `permission` on this patient, or refuses. A patient outside
   * the caller's clinic group is the same 404 as no patient at all. Anything else that is not
   * allowed is a 403. Both are recorded in the caller's group, and stay recorded when the
   * caller's transaction rolls back. Pass the transaction the work runs in.
   *
   * This is also the one place that knows about restricted records, sharing consent and
   * break-glass grants. A domain that calls it gets all three without code of its own, as
   * long as it spreads `audit` into its audit entries.
   */
  async require<P extends Permission>(
    ctx: TenantContext,
    tx: Db,
    patientId: string,
    permission: P,
  ): Promise<PatientGrant<P>> {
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
        // Whoever reviews a grant should also see what was tried and refused while it was open.
        ...(facts?.grantId && { breakGlassGrantId: facts.grantId }),
        outcome: 'denied',
      });
      throw facts ? forbidden() : notFound('patient');
    }
    const readsRecord = POLICY[permission].breakGlass;
    return {
      patientId,
      permission,
      ...decision,
      clinicIds: facts.clinicIds,
      audit: {
        patientId,
        ...(decision.clinicId && { clinicId: decision.clinicId }),
        ...(readsRecord && facts.grantId && { breakGlassGrantId: facts.grantId }),
        ...(readsRecord && facts.sharingConsentId && { consentId: facts.sharingConsentId }),
      },
      allows: (other) => decide(ctx, facts, other) !== null,
      basisFor: (other) => decide(ctx, facts, other)?.basis ?? null,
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
      select: {
        id: true,
        restricted: true,
        clinics: { select: { clinicId: true }, orderBy: { id: 'asc' } },
      },
    });
    if (!patient) return null;
    const clinicIds = patient.clinics.map((row) => row.clinicId);
    const facts = { id: patient.id, clinicIds, ...PLAIN };

    // The rest matters only to physicians and nurses, and is read only when it can change
    // the answer: for a restricted record, or for a patient of clinics where they are neither.
    const { actor } = ctx;
    if (actor.kind !== 'staff') return facts;
    const clinician = asClinician(actor);
    if (clinician.length === 0) return facts;
    const atTheirClinic = clinician.some(({ clinicId }) => clinicIds.includes(clinicId));
    const clinicalPartsClosed =
      patient.restricted && !(await this.onCareTeam(ctx, tx, patientId, actor.staffMemberId));
    if (atTheirClinic && !clinicalPartsClosed) return facts;

    return {
      ...facts,
      clinicalPartsClosed,
      // Somebody at one of the patient's clinics gains nothing from the consent.
      sharingConsentId: atTheirClinic ? null : await this.sharingConsent(ctx, tx, patientId),
      grantId: await this.breakGlass.openGrantId(ctx, tx, patientId),
    };
  }

  private async sharingConsent(ctx: TenantContext, tx: Db, patientId: string) {
    const { given, consentId } = await this.consents.current(ctx, tx, patientId, 'group_sharing');
    return given ? consentId : null;
  }

  private async onCareTeam(ctx: TenantContext, tx: Db, patientId: string, staffMemberId: string) {
    const rows = await tx.careTeamMember.count({
      where: { clinicGroupId: ctx.clinicGroupId, patientId, staffMemberId, removedAt: null },
    });
    return rows > 0;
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

  // A restricted record keeps its clinical parts for the care team. Being on the team
  // narrows who may use the clinic rule. It gives nobody more than their role does.
  const closed = patient.clinicalPartsClosed && isClinical(permission);
  if (!closed) {
    // For staff, `own` means rows they wrote, such as a visit note. Whether this patient is
    // theirs to work with is still the clinic question, and the owning service checks
    // authorship.
    const reachable = new Set([...grant.clinicIds, ...grant.ownClinicIds]);
    const clinicId = patient.clinicIds.find((id) => reachable.has(id));
    if (clinicId) return { basis: 'clinic', clinicId };
    if (grant.group) return { basis: 'group' };
  }

  // The two ways past the clinic rule. Both are for reading the record, which is what the
  // policy marks `breakGlass`, and for somebody whose role as a physician or nurse allows the
  // same thing at their own clinic. A grant held by somebody who has since lost that role
  // opens nothing. Today every such row is open to both roles, so the role check never
  // refuses anyone who got this far. It is here for the day the matrix marks a row that only
  // physicians have.
  if (actor.kind !== 'staff' || !POLICY[permission].breakGlass) return null;
  const asTheirRole = grantFor({ kind: 'staff', clinicRoles: asClinician(actor) }, permission);
  if (asTheirRole.clinicIds.length === 0) return null;
  if (patient.sharingConsentId && !closed) return { basis: 'sharing' };
  if (patient.grantId) return { basis: 'break-glass' };
  return null;
}
