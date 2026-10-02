import { grantFor, type Grant, type Permission } from '@wardline/permissions';
import type { AuditEntry, AuditService } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import type { Database } from '../../platform/database';
import { ProblemError } from '../../platform/problem';

/** How far a permission reaches for this caller. A job acts for the whole clinic group. */
export function reachOf(ctx: TenantContext, permission: Permission): Grant {
  const subject = subjectOf(ctx.actor);
  if (!subject) return { group: true, clinicIds: [], ownClinicIds: [], own: false };
  return grantFor(subject, permission);
}

export function reaches(grant: Grant, clinicId: string): boolean {
  return grant.group || grant.clinicIds.includes(clinicId);
}

/**
 * The caller may use the route, and not on this row. Thrown inside a transaction, so that
 * nothing the transaction did is kept.
 */
export class Refused extends Error {
  constructor(
    readonly entry: Omit<AuditEntry, 'outcome'>,
    readonly code = 'forbidden',
  ) {
    super(code);
  }
}

/** Runs the work. If it refuses the caller, records the refusal and answers 403. */
export async function recordingRefusals<T>(
  ctx: TenantContext,
  db: Database,
  audit: AuditService,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    // Outside the transaction that was rolled back, or the refusal would vanish with it.
    await audit.record(ctx, db.for(ctx), { ...error.entry, outcome: 'denied' });
    throw new ProblemError(403, error.code);
  }
}

/** Whether the database refused a row because another one already has the same unique value. */
export function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'P2002';
}
