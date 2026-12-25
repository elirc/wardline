import type { Permission } from '@wardline/permissions';
import type { AuditEntry } from '../../platform/audit';

/**
 * A patient the caller has already checked, with the permission of its own route. Privacy is
 * a foundation domain and calls nobody (docs/domain-map.md, rule 5), so the answer of
 * `PatientAccess.require` is passed in. It has this shape.
 *
 * Each method here names the permission it needs, so the answer to a different question does
 * not compile: a check for reading consents cannot be handed to the method that records them.
 */
export interface CheckedPatient<P extends Permission = Permission> {
  patientId: string;
  /** What the caller asked `PatientAccess` about. */
  permission: P;
  audit: Pick<AuditEntry, 'patientId' | 'clinicId' | 'breakGlassGrantId' | 'consentId'>;
}
