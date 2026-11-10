import type { Db } from '@wardline/db';
import type { DomainEvent } from '@wardline/events';
import { multiplyCents } from '@wardline/money';
import { localDateAt } from '@wardline/time';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { EventConsumer, OnEvent } from '../../platform/events';
import { lockVisitBilling } from './billing.sql';
import { openDraft } from './claim-drafts';
import { primaryCoverOn, zoneOf } from './directory';

/**
 * Turns a completed visit into charges and a draft claim (ADR 6). Everything is written in
 * the transaction that marks the event as handled: the charges, the claim with its lines, and
 * the audit entries. So a visit is billed in full or not at all, and a repeated event, or two
 * workers with the same one, bill it once.
 */
@EventConsumer('billing.visits')
export class VisitBilling {
  constructor(private readonly audit: AuditService) {}

  @OnEvent('visit.completed')
  async bill(ctx: TenantContext, tx: Db, event: DomainEvent<'visit.completed'>) {
    const { clinicGroupId } = ctx;
    const { visitId, patientId, clinicId, serviceCodes, appointmentStartsAt } = event.payload;
    if (serviceCodes.length === 0) return;

    // The platform stops a repeat of this event. A visit is completed once, so no second
    // event about it is expected either, but if one ever came, it would wait here and then
    // find the visit billed.
    await lockVisitBilling(tx, clinicGroupId, visitId);
    if ((await tx.charge.count({ where: { clinicGroupId, visitId } })) > 0) return;

    const listed = await tx.serviceCode.findMany({
      where: { clinicGroupId, code: { in: serviceCodes.map(({ code }) => code) } },
      select: { id: true, code: true, unitPriceCents: true },
    });
    const priceOf = new Map(listed.map((row) => [row.code, row]));
    const charges = await tx.charge.createManyAndReturn({
      data: serviceCodes.map(({ code, quantity }) => {
        // Records does not check codes against the price list. An unknown one still becomes a
        // charge, at nothing, so that the service is not lost: billing prices or voids it,
        // and the claim cannot be submitted before that.
        const price = priceOf.get(code);
        const unitPriceCents = price?.unitPriceCents ?? 0;
        return {
          clinicGroupId,
          visitId,
          patientId,
          clinicId,
          serviceCodeId: price?.id ?? null,
          code,
          quantity,
          unitPriceCents,
          amountCents: multiplyCents(unitPriceCents, quantity),
          status: price ? ('billable' as const) : ('unpriced' as const),
          sourceEventId: event.id,
        };
      }),
    });
    await this.audit.record(ctx, tx, {
      action: 'charge:create',
      resourceType: 'charge',
      resourceIds: charges.map((charge) => charge.id),
      patientId,
      clinicId,
    });

    // A visit can be opened and completed days later. The policy is the one of the day the
    // patient was seen, which is the day the appointment began, and that day is read on the
    // clinic's calendar: late in the evening it is already tomorrow in UTC.
    const serviceDate = localDateAt(new Date(appointmentStartsAt), await zoneOf(tx, clinicId));
    const cover = await primaryCoverOn(tx, patientId, serviceDate);
    // No insurance that day: the charges stand, and are for the patient's statement.
    if (!cover) return;
    const claim = await openDraft(tx, clinicGroupId, {
      visitId,
      patientId,
      clinicId,
      serviceDate,
      cover,
      charges,
    });
    await this.audit.record(ctx, tx, {
      action: 'claim:create',
      resourceType: 'claim',
      resourceId: claim.id,
      patientId,
      clinicId,
      // The claim copies the member's numbers from the policy.
      fieldGroups: ['insurance'],
    });
  }
}
