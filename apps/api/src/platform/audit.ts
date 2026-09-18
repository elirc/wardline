import { Injectable } from '@nestjs/common';
import type { Db } from '@wardline/db';
import type { Permission } from '@wardline/permissions';
import type { TenantContext } from './context';

export interface AuditEntry {
  action: Permission;
  resourceType: string;
  resourceId?: string;
  /** Every row a search or a list returned. */
  resourceIds?: string[];
  patientId?: string;
  clinicId?: string;
  /** Names of the field groups shown or changed. Never their values. */
  fieldGroups?: string[];
  breakGlassGrantId?: string;
  outcome?: 'allowed' | 'denied';
}

/**
 * Records who read or changed a patient record (ADR 4). For a change, pass the transaction
 * that makes it. For a read, await this before returning: if it fails, so does the request.
 */
@Injectable()
export class AuditService {
  async record(ctx: TenantContext, db: Db, entry: AuditEntry): Promise<void> {
    const { actor } = ctx;
    await db.auditEvent.create({
      data: {
        ...entry,
        clinicGroupId: ctx.clinicGroupId,
        actorAccountId: 'accountId' in actor ? actor.accountId : null,
        actorKind: actor.kind,
        actorRoles: rolesOf(ctx, entry.clinicId),
        sessionId: ctx.sessionId ?? null,
        requestId: ctx.requestId ?? null,
      },
    });
  }
}

/** The roles held at the clinic in question, or all of them when no single clinic applies. */
function rolesOf({ actor }: TenantContext, clinicId?: string): string[] {
  if (actor.kind === 'operator') return ['system_admin'];
  if (actor.kind !== 'staff') return [];
  const held = actor.clinicRoles.filter((held) => !clinicId || held.clinicId === clinicId);
  return [...new Set(held.map(({ role }) => role))];
}
