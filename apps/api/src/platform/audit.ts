import { Injectable } from '@nestjs/common';
import type { Db, Prisma } from '@wardline/db';
import { STAFF_ROLES, type Permission } from '@wardline/permissions';
import type { TenantContext } from './context';
import { Database } from './database';

/**
 * What was done. Usually the permission it needed. A change that is made under another
 * change's permission has a name of its own here, so that the log tells the two apart. So
 * has what the system does on nobody's permission, such as billing a completed visit.
 */
export type AuditAction =
  | Permission
  | 'appointment:confirm'
  | 'appointment:no-show'
  | 'charge:create'
  | 'charge:void'
  | 'claim:create'
  | 'claim:correct';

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

/** A key that holds the ID of one of our rows. */
const ID = 'id';
type Shape = Readonly<Record<string, readonly string[] | typeof ID>>;

/**
 * What an audit entry may say about a change, for the actions where "who did it to which row"
 * does not answer the question. This table is the whole rule. For each action it lists the
 * shapes a detail may have, and for each key either the codes it may hold or that it holds an
 * ID. The type and the check at run time both come from it, so they cannot drift apart.
 *
 * There is no place here for free text. A patient is named in the entry's `patientId` and
 * never in `detail`: the patient index looks at that column, and so does the rule that system
 * admins see patients by ID only. An audit row can never be deleted, so a new line in this
 * table is reviewed by the owner of the audit log.
 */
export const AUDIT_DETAILS = {
  'staff:manage': [
    { change: ['invited', 'left'] },
    { change: ['given', 'taken'], role: STAFF_ROLES, clinicId: ID },
  ],
  /** The permission itself arrives with the route that makes a staff member bookable. */
  'provider:manage': [{ change: ['made-bookable'] }],
} as const satisfies Record<string, readonly Shape[]>;

type ValueOf<V> = V extends typeof ID ? string : V extends readonly (infer Code)[] ? Code : never;
type DetailOfShape<S> = { -readonly [K in keyof S]: ValueOf<S[K]> };

/** The detail each action may carry, as the table above says it. */
export type AuditDetails = {
  [A in keyof typeof AUDIT_DETAILS]: DetailOfShape<(typeof AUDIT_DETAILS)[A][number]>;
};

/** Whatever an entry may name as its action, so that this follows when that list grows. */
type Action = AuditEntry['action'];
type DetailOf<A extends Action> = [A] extends [keyof AuditDetails] ? AuditDetails[A] : never;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The compiler stops a wrong detail only when it is written out as a literal. A variable with
 * an extra key compiles, and an ID is any `string` to it. So every detail is held against the
 * table once more here: exactly the keys of one shape, a code from the list, a UUID for an ID.
 */
function checkDetail(action: string, detail: object): void {
  const shapes: readonly Shape[] = Object.hasOwn(AUDIT_DETAILS, action)
    ? AUDIT_DETAILS[action as keyof typeof AUDIT_DETAILS]
    : [];
  const given = Object.entries(detail);
  const fits = (shape: Shape) =>
    given.length === Object.keys(shape).length &&
    given.every(([key, value]) => {
      const allowed = Object.hasOwn(shape, key) ? shape[key] : undefined;
      if (allowed === undefined || typeof value !== 'string') return false;
      return allowed === ID ? UUID.test(value) : allowed.includes(value);
    });
  if (!shapes.some(fits)) {
    throw new Error('An audit detail may hold only the keys, codes and IDs listed for its action');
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
  record<A extends Action>(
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
    if (detail) checkDetail(entry.action, detail);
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
