import { Injectable } from '@nestjs/common';
import type { Db } from '@wardline/db';
import type { Permission } from '@wardline/permissions';
import type { TenantContext } from './context';
import { Database } from './database';

/**
 * A permission name. `route:use` is for a caller who was refused on a route that asks for no
 * permission, where there is no better name for what they tried.
 */
export type AuditAction = Permission | 'route:use';

export interface AuditEntry {
  action: AuditAction;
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
 * Records who read or changed a patient record (ADR 4). A change uses `record`, with the
 * transaction that makes it. A read, a search or a refusal uses `recordAlways`. Await either
 * before returning: if it fails, so does the request.
 */
@Injectable()
export class AuditService {
  constructor(private readonly db: Database) {}

  /**
   * For what was shown or refused. The entry is kept whatever becomes of the transaction that
   * `tx` belongs to: it commits with it, or is written after the rollback. Outside a
   * transaction it is written at once. Only transactions from `Database.transaction` can do
   * this, and any other is refused.
   */
  async recordAlways(ctx: TenantContext, tx: Db, entry: AuditEntry): Promise<void> {
    await this.db.keep(tx, (db) => this.record(ctx, db, entry));
  }

  /** For a change. The entry shares the fate of `db`, which is the transaction of the change. */
  async record(ctx: TenantContext, db: Db, entry: AuditEntry): Promise<void> {
    const { actor } = ctx;
    await db.auditEvent.create({
      data: {
        ...entry,
        clinicGroupId: ctx.clinicGroupId,
        actorAccountId: 'accountId' in actor ? actor.accountId : null,
        actorClientId: actor.kind === 'service' ? actor.clientId : null,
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
