import { Injectable, Logger } from '@nestjs/common';
import { Database } from '../../platform/database';
import { Scheduled } from '../../platform/events';
import { ensureNextAuditPartitions } from './audit-partitions.sql';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The name to alert on. It is in the log line and in the error of the failed run. */
export const AUDIT_PARTITION_ALARM = 'audit-default-partition';

/**
 * Keeps the monthly partitions of the audit log three months ahead of the calendar. A month
 * needs it once, and the job runs every day, so that a missed run or a failed one costs a
 * day and not a month. Running it again does nothing.
 *
 * A row in the default partition is the alarm. It means an entry was written for a month
 * that had no partition, and that month cannot get one until the row is moved: see
 * docs/data-model.md. The run logs an error and fails, every day until somebody has done so.
 */
@Injectable()
export class AuditPartitionsJob {
  private readonly logger = new Logger(AuditPartitionsJob.name);

  constructor(private readonly db: Database) {}

  @Scheduled('audit-partitions', DAY_MS)
  async run(): Promise<void> {
    const { strayRows, blockedMonths } = await ensureNextAuditPartitions(this.db.unscoped);
    if (strayRows === 0 && blockedMonths === 0) return;
    this.logger.error({
      msg: 'the default partition of the audit log holds rows',
      alarm: AUDIT_PARTITION_ALARM,
      strayRows,
      blockedMonths,
    });
    throw new Error(
      `${AUDIT_PARTITION_ALARM}: ${strayRows} rows in the default partition, ` +
        `${blockedMonths} months without a partition`,
    );
  }
}
