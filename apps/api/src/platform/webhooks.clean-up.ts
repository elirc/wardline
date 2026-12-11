import { Injectable, Logger } from '@nestjs/common';
import { Database } from './database';
import { Scheduled } from './events';
import { emptyOldBodies } from './webhooks.sql';

const DAY_MS = 24 * 60 * 60_000;
/** A delivery that was processed or ignored keeps its body this long, for looking into it. */
export const KEEP_PROCESSED_DAYS = 30;
/** No body stays longer than this, also when the delivery never got processed. */
export const KEEP_ANY_DAYS = 90;
/** Small enough that one statement holds its locks for milliseconds. */
const BATCH = 1_000;

/**
 * Empties the bodies of old partner deliveries (docs/data-model.md, `webhook_deliveries`). A body is
 * the partner's message as it was signed, with patient data in it, and nothing needs it once
 * the message has been processed. The row stays, so a repeat is still recognised.
 *
 * It works in batches, one short statement each. A run that stops halfway has finished the
 * batches it did, and running it again, or twice at once, only finds less to do.
 */
@Injectable()
export class WebhookBodyCleanUp {
  private readonly logger = new Logger(WebhookBodyCleanUp.name);

  constructor(private readonly db: Database) {}

  // There is no quiet hour across the clinics' time zones (ADR 8), and a day more or less
  // does not matter for limits of 30 and 90 days.
  @Scheduled('webhook-inbox.clean-up', DAY_MS)
  async runScheduled(): Promise<void> {
    await this.run();
  }

  /** Empties every body that was old enough at `now`. Returns how many. */
  async run(now = new Date(), batchSize = BATCH): Promise<number> {
    const limits = {
      processedBefore: new Date(now.getTime() - KEEP_PROCESSED_DAYS * DAY_MS),
      receivedBefore: new Date(now.getTime() - KEEP_ANY_DAYS * DAY_MS),
    };
    let emptied = 0;
    let handled: number;
    do {
      handled = await emptyOldBodies(this.db.unscoped, limits, batchSize);
      emptied += handled;
    } while (handled === batchSize);
    // A count only. The rows hold patient data and are not named here.
    this.logger.log({ msg: 'webhook bodies emptied', emptied });
    return emptied;
  }
}
