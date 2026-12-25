import { Injectable, Logger } from '@nestjs/common';
import type { Db } from '@wardline/db';
import { Database } from '../../platform/database';
import { Scheduled } from '../../platform/events';
import {
  deleteExpiredPasswordResets,
  deleteExpiredSessions,
  forgetExpiredCodes,
} from './clean-up.sql';
import { SESSION_LIFETIME_MS } from './sessions';

const DAY_MS = 24 * 60 * 60_000;
/** Small enough that one statement holds its locks for milliseconds. */
const BATCH = 1_000;

interface Kind {
  name: 'sessions' | 'passwordResets' | 'codes';
  /** How long a row is kept after it ran out. */
  keepMs: number;
  batch(db: Db, before: Date, limit: number): Promise<number>;
}

const KINDS: readonly Kind[] = [
  { name: 'sessions', keepMs: 0, batch: deleteExpiredSessions },
  { name: 'passwordResets', keepMs: 0, batch: deleteExpiredPasswordResets },
  // While the sign-in a code was sent for can still be answered, a wrong try must go on
  // getting "this code is spent, sign in again", which needs the old code's row as it was.
  // After a session's full lifetime no such sign-in is left.
  { name: 'codes', keepMs: SESSION_LIFETIME_MS, batch: forgetExpiredCodes },
];

export type CleanUpResult = Record<Kind['name'], number>;

/**
 * Removes what identity keeps only for a while: sessions, reset links and sign-in codes that
 * have run out (docs/data-model.md, "Deleting"). Everything else stays, and so do rows that
 * are revoked or used and have not reached their end yet.
 *
 * It works in batches, one short statement each, so it never holds many locks or a long
 * transaction. A run that stops halfway has finished the batches it did, and running it
 * again, or twice at once, only finds less to do.
 */
@Injectable()
export class IdentityCleanUp {
  private readonly logger = new Logger(IdentityCleanUp.name);

  constructor(private readonly db: Database) {}

  // There is no quiet hour across the clinics' time zones (ADR 8), so the time of day does
  // not matter. Once a day is enough: these rows are already useless, and they are small.
  @Scheduled('identity.clean-up', DAY_MS)
  async runScheduled(): Promise<void> {
    await this.run();
  }

  /** Cleans up everything that had run out by `now`. Returns how many rows of each kind. */
  async run(now = new Date(), batchSize = BATCH): Promise<CleanUpResult> {
    const done: CleanUpResult = { sessions: 0, passwordResets: 0, codes: 0 };
    const failures: unknown[] = [];
    for (const { name, keepMs, batch } of KINDS) {
      const before = new Date(now.getTime() - keepMs);
      try {
        let handled: number;
        do {
          handled = await batch(this.db.unscoped, before, batchSize);
          done[name] += handled;
        } while (handled === batchSize);
      } catch (error) {
        // One kind that fails must not keep the others from being cleaned.
        this.logger.error({ err: error, msg: 'clean-up failed', kind: name });
        failures.push(error);
      }
    }
    this.logger.log({ msg: 'clean-up done', ...done });
    if (failures.length > 0) throw failures[0];
    return done;
  }
}
