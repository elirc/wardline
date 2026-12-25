import type { Db } from '@wardline/db';

/*
 * Raw SQL, because these statements visit every clinic group on purpose, and because Prisma
 * cannot say SKIP LOCKED. Each one handles at most `limit` rows and returns how many.
 *
 * SKIP LOCKED is what lets the clean-up run beside normal use. It never waits for a row that
 * a request is working on, so it cannot be part of a deadlock with sign-in or a password
 * reset, whatever order they lock in. A row it skips is still there the next night.
 */

/** Sessions past their 12-hour end. Nothing can use them: `SessionService.find` refuses them. */
export function deleteExpiredSessions(db: Db, before: Date, limit: number): Promise<number> {
  return db.$executeRaw`
    WITH batch AS (
      SELECT id FROM sessions
      WHERE expires_at < ${before}
      ORDER BY expires_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    DELETE FROM sessions s USING batch WHERE s.id = batch.id`;
}

/** Reset links and invitations past their end, used or not. */
export function deleteExpiredPasswordResets(db: Db, before: Date, limit: number): Promise<number> {
  return db.$executeRaw`
    WITH batch AS (
      SELECT id FROM password_resets
      WHERE expires_at < ${before}
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    DELETE FROM password_resets r USING batch WHERE r.id = batch.id`;
}

/**
 * Sign-in codes that ran out before `before`. The row stays, because an account has one
 * factor for good. Only the hash of the dead code goes.
 */
export function forgetExpiredCodes(db: Db, before: Date, limit: number): Promise<number> {
  return db.$executeRaw`
    WITH batch AS (
      SELECT id FROM mfa_factors
      WHERE code_expires_at < ${before}
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE mfa_factors f
    SET code_hash = NULL, code_expires_at = NULL, attempts_left = 0
    FROM batch WHERE f.id = batch.id`;
}
