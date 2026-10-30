import { Injectable, Logger } from '@nestjs/common';
import type { Db, Prisma } from '@wardline/db';
import { systemContext, type TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { Scheduled } from '../../platform/events';
import { MessageGateway } from '../../platform/messages';
import { ClinicsService } from '../clinics';
import { PatientReach } from '../patients';
import { ConsentService } from '../privacy';
import { AppointmentsService } from '../scheduling';
import { reminderText } from './reminder-text';
import { claimReminder, dueReminders, type DueReminder } from './reminders.sql';

const JOB = 'notifications.send-reminders';
const PAGE = 200;
/** Each one holds a database connection while the provider answers. */
const AT_ONCE = 3;
const MAX_ATTEMPTS = 3;

/** Why a reminder was not sent, as `skipped_reason` keeps it. */
export const SKIPPED = {
  /** The appointment had started by the time the reminder came up. */
  tooLate: 'too_late',
  noConsent: 'no_consent',
  noAddress: 'no_address',
} as const;

/** The clock of one run. It starts at the run's `now` and moves on while the run lasts. */
type Clock = () => Date;

type Outcome = Pick<
  Prisma.ReminderUncheckedUpdateInput,
  'status' | 'skippedReason' | 'attempts' | 'lastAttemptAt'
>;

const skipped = (skippedReason: string): Outcome => ({ status: 'skipped', skippedReason });

/**
 * Sends the reminders that are due. Each reminder has a transaction of its own, which holds
 * the row from the claim to the new status, so one slow or failing message keeps no other
 * waiting and undoes no other.
 */
@Injectable()
export class ReminderSender {
  private readonly logger = new Logger(ReminderSender.name);

  constructor(
    private readonly db: Database,
    private readonly gateway: MessageGateway,
    private readonly appointments: AppointmentsService,
    private readonly clinics: ClinicsService,
    private readonly consents: ConsentService,
    private readonly reach: PatientReach,
  ) {}

  @Scheduled(JOB, 60_000)
  async run(): Promise<void> {
    await this.sendDue();
  }

  /**
   * Handles every reminder that is due at `now`, in every group, and returns how many. Each
   * row is visited once per run: one that keeps failing waits for the next run.
   */
  async sendDue(now = new Date()): Promise<number> {
    // A run with a backlog can last many minutes. What is due is decided once, at `now`, and
    // an attempt is dated `now` too, so the next try comes a little early and never late.
    // Whether an appointment has begun is asked of this clock, when its message goes out.
    const started = Date.now();
    const clock: Clock = () => new Date(now.getTime() + Date.now() - started);
    let handled = 0;
    let after: DueReminder | undefined;
    for (;;) {
      const page = await dueReminders(this.db.unscoped, now, PAGE, after);
      for (let start = 0; start < page.length; start += AT_ONCE) {
        const results = await Promise.all(
          page.slice(start, start + AT_ONCE).map((reminder) => this.handle(reminder, now, clock)),
        );
        handled += results.filter(Boolean).length;
      }
      after = page.at(-1);
      if (page.length < PAGE) return handled;
    }
  }

  /** False when another worker had the reminder, or when it could not be handled this time. */
  private async handle(reminder: DueReminder, now: Date, clock: Clock): Promise<boolean> {
    const ctx = systemContext(reminder.clinicGroupId, JOB);
    try {
      return await this.db.transaction(ctx, async (tx) => {
        const claimed = await claimReminder(tx, ctx.clinicGroupId, reminder.id, now);
        if (!claimed) return false;
        const outcome = await this.attempt(ctx, tx, { ...reminder, ...claimed }, now, clock);
        await tx.reminder.update({ where: { id: reminder.id }, data: outcome });
        return true;
      });
    } catch (error) {
      // The row is still pending, so the next run tries again. IDs only (docs/architecture.md).
      this.logger.error({ msg: 'reminder not handled', reminder: reminder.id, err: error });
      return false;
    }
  }

  private async attempt(
    ctx: TenantContext,
    tx: Db,
    reminder: DueReminder & { attempts: number },
    now: Date,
    clock: Clock,
  ): Promise<Outcome> {
    // Asked of Scheduling with the row held, as late as it can be asked. The event that made
    // the reminder says only how things were.
    const standing = await this.appointments.standing(ctx, tx, reminder.appointmentId);
    if (!standing) return { status: 'cancelled' };
    if (standing.startsAt <= clock()) return skipped(SKIPPED.tooLate);
    const { channel } = reminder;
    const { patientId } = standing;
    // Consent first: without it the address is not even read.
    const consent = await this.consents.current(ctx, tx, patientId, channel);
    if (!consent.given) return skipped(SKIPPED.noConsent);
    const to = await this.reach.addressOf(ctx, tx, patientId, channel);
    if (!to) return skipped(SKIPPED.noAddress);
    // Clinics answers on a connection of its own, for the length of one small read.
    const { name: clinicName } = await this.clinics.get(ctx, standing.clinicId);

    const attempt = reminder.attempts + 1;
    const delivery = { clinicGroupId: ctx.clinicGroupId, patientId, reminderId: reminder.id };
    try {
      // One key for every attempt, because every attempt says the same. If the provider took
      // the message and this transaction then fails, the next run asks again and the provider
      // sends nothing twice.
      await this.gateway.send(
        { channel, to, ...reminderText(channel, { ...standing, clinicName }) },
        `reminder.${reminder.id}`,
      );
    } catch (error) {
      const failure = error instanceof Error ? error.message.slice(0, 200) : 'unknown';
      await tx.messageDelivery.create({
        data: { ...delivery, channel, attempt, status: 'failed', failure },
      });
      return {
        status: attempt >= MAX_ATTEMPTS ? 'failed' : 'pending',
        attempts: attempt,
        lastAttemptAt: now,
      };
    }
    await tx.messageDelivery.create({ data: { ...delivery, channel, attempt, status: 'sent' } });
    return { status: 'sent', attempts: attempt, lastAttemptAt: now };
  }
}
