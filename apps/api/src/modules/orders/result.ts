import type { Db } from '@wardline/db';
import type { TenantContext } from '../../platform/context';
import type { Database } from '../../platform/database';

/**
 * Why Orders did not do what was asked. Each is the stable `code` of the API's answer, and the
 * controller knows the status that goes with it.
 */
export type OrderRefusal =
  | 'forbidden'
  | 'patient-not-found'
  | 'visit-not-found'
  | 'order-not-found'
  | 'invalid-cursor'
  | 'outdated-version'
  | 'invalid-transition'
  | 'visit-not-open';

export type Refused = { ok: false; reason: OrderRefusal };

/**
 * What every service method of Orders answers: the value, or the reason there is none. A
 * method throws only when something broke, such as the database.
 */
export type Result<T> = { ok: true; value: T } | Refused;

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const refused = (reason: OrderRefusal): Refused => ({ ok: false, reason });

/** Carries a refusal out of a transaction, which ends without a commit only when its work throws. */
class RolledBack extends Error {
  constructor(readonly reason: OrderRefusal) {
    super(reason);
  }
}

/**
 * Runs work in one transaction, and keeps what it wrote only when the answer is a value. A
 * refusal rolls everything back, whatever had been written before it. Audit entries that were
 * recorded with `recordAlways` stay, as they do after any rollback (ADR 4).
 */
export async function attempt<T>(
  db: Database,
  ctx: TenantContext,
  work: (tx: Db) => Promise<Result<T>>,
): Promise<Result<T>> {
  try {
    return await db.transaction(ctx, async (tx) => {
      const result = await work(tx);
      if (!result.ok) throw new RolledBack(result.reason);
      return result;
    });
  } catch (error) {
    if (error instanceof RolledBack) return refused(error.reason);
    throw error;
  }
}
