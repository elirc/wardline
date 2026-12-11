import { Injectable } from '@nestjs/common';
import type { ClaimsAgeing, ClaimsAgeingAmounts, ClaimsAgeingQuery } from '@wardline/contracts';
import { grantFor, type Grant } from '@wardline/permissions';
import { addDays, dayBounds, localDateAt } from '@wardline/time';
import { AuditService } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { forbidden, notFound } from '../../platform/problem';
import { openClaimsByAge, type AgeLimits } from './claims-ageing.sql';
import { zonesOf } from './directory';

const PERMISSION = 'report.claims-ageing:read';
const TOO_LARGE = 'A total of cents is too large';

/** A sum of whole cents, as a number. One too large to hold exactly must not go out rounded. */
function toCents(sum: bigint): number {
  const cents = Number(sum);
  if (!Number.isSafeInteger(cents)) throw new RangeError(TOO_LARGE);
  return cents;
}

const NOTHING: ClaimsAgeingAmounts = {
  days0to30Cents: 0,
  days31to60Cents: 0,
  days61to90Cents: 0,
  over90DaysCents: 0,
  totalCents: 0,
  claims: 0,
};

const plus = (a: ClaimsAgeingAmounts, b: ClaimsAgeingAmounts): ClaimsAgeingAmounts => ({
  days0to30Cents: a.days0to30Cents + b.days0to30Cents,
  days31to60Cents: a.days31to60Cents + b.days31to60Cents,
  days61to90Cents: a.days61to90Cents + b.days61to90Cents,
  over90DaysCents: a.over90DaysCents + b.over90DaysCents,
  totalCents: a.totalCents + b.totalCents,
  claims: a.claims + b.claims,
});

/**
 * Claims ageing: a report, and a question about Billing's own table, so Billing answers it.
 * It is worked out when it is asked for, because a claim changes whenever the clearinghouse
 * answers, and the people who work the list expect the report to agree with it.
 */
@Injectable()
export class ClaimsAgeingService {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /**
   * Open claims by clinic, payer and age, at one clinic or at every clinic where the caller
   * holds the permission. It names no patient, so reading it leaves no audit entry. A refusal
   * does.
   */
  async read(
    ctx: TenantContext,
    { clinicId }: ClaimsAgeingQuery,
    now = new Date(),
  ): Promise<ClaimsAgeing> {
    const db = this.db.for(ctx);
    const subject = subjectOf(ctx.actor);
    // A job acts for the whole clinic group.
    const reach: Pick<Grant, 'group' | 'clinicIds'> = subject
      ? grantFor(subject, PERMISSION)
      : { group: true, clinicIds: [] };
    if (clinicId && !reach.group && !reach.clinicIds.includes(clinicId)) {
      await this.audit.recordAlways(ctx, db, {
        action: PERMISSION,
        resourceType: 'report',
        clinicId,
        outcome: 'denied',
      });
      throw forbidden();
    }
    const wanted = clinicId ? [clinicId] : reach.group ? undefined : [...reach.clinicIds];
    const clinics = await zonesOf(db, wanted);
    if (clinicId && clinics.length === 0) throw notFound('clinic');

    // An age is a number of days on the clinic's calendar. A claim sent 30 days ago is in the
    // first bucket until midnight there, at whatever hour it was sent.
    const limits = clinics.map(({ id, timeZone }): AgeLimits => {
      const today = localDateAt(now, timeZone);
      const from = (days: number) => dayBounds(addDays(today, -days), timeZone).start.toISOString();
      return { clinicId: id, from30: from(30), from60: from(60), from90: from(90) };
    });
    const rows = limits.length > 0 ? await openClaimsByAge(db, ctx.clinicGroupId, limits) : [];

    const items = rows.map((row) => ({
      clinicId: row.clinicId,
      payerCode: row.payerCode,
      payerName: row.payerName,
      days0to30Cents: toCents(row.days0to30),
      days31to60Cents: toCents(row.days31to60),
      days61to90Cents: toCents(row.days61to90),
      over90DaysCents: toCents(row.over90),
      totalCents: toCents(row.days0to30 + row.days31to60 + row.days61to90 + row.over90),
      claims: row.claims,
    }));
    const totals = items.reduce<ClaimsAgeingAmounts>(plus, NOTHING);
    // The rows were safe one by one. Together they have to be safe too.
    if (!Number.isSafeInteger(totals.totalCents)) throw new RangeError(TOO_LARGE);
    return { asOf: now.toISOString(), items, totals };
  }
}
