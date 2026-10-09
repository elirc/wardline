import { Injectable } from '@nestjs/common';
import type { Db, Prisma } from '@wardline/db';
import type { Permission, StaffRole } from '@wardline/permissions';
import type { TenantContext } from './context';
import { Database } from './database';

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
 * What changed, for the actions where "who did it to which row" does not answer the question.
 * Each action lists the keys it may use, and every value is a code from a fixed list or an ID.
 * There is no place for free text or patient data, and an action that is not listed here
 * cannot carry a detail at all. Adding one is a change to this type, which the owner of the
 * audit log reviews.
 */
export interface AuditDetails {
  'staff:manage':
    | { change: 'invited' | 'left' }
    | { change: 'given' | 'taken'; role: StaffRole; clinicId: string };
  /** The permission itself arrives with the route that makes a staff member bookable. */
  'provider:manage': { change: 'made-bookable' };
}

type DetailOf<A extends Permission> = [A] extends [keyof AuditDetails] ? AuditDetails[A] : never;

/** Codes and IDs look like this. A sentence, a name or a date of birth does not. */
const CODE = /^[A-Za-z0-9_:.-]{1,64}$/;

/** The type cannot see a value that arrives as `string`, such as an ID. This can. */
function checkDetail(detail: object): void {
  const values = Object.values(detail);
  if (
    values.length > 8 ||
    !values.every((value) => typeof value === 'string' && CODE.test(value))
  ) {
    throw new Error('An audit detail holds a few codes and IDs, and nothing else');
  }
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
  record<A extends Permission>(
    ctx: TenantContext,
    db: Db,
    entry: AuditEntry & { action: A; detail?: DetailOf<A> },
  ): Promise<void>;
  async record(
    ctx: TenantContext,
    db: Db,
    { detail, ...entry }: AuditEntry & { detail?: object },
  ): Promise<void> {
    const { actor } = ctx;
    if (detail) checkDetail(detail);
    await db.auditEvent.create({
      data: {
        ...entry,
        ...(detail && { detail: detail as Prisma.InputJsonObject }),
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
