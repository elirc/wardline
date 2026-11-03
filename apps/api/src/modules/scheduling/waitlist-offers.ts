import { Logger } from '@nestjs/common';
import type { Db } from '@wardline/db';
import type { DomainEvent } from '@wardline/events';
import { localDateAt } from '@wardline/time';
import { systemContext, type TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { EventConsumer, OnEvent, Outbox, Scheduled } from '../../platform/events';
import { toDbDate } from './columns';
import { bookableAt } from './directory';
import { lockProvider } from './scheduling.sql';
import { SlotsService } from './slots.service';

/** How long someone has to answer an offer. */
export const OFFER_MS = 30 * 60_000;
/** A time that comes free with less notice than this is not offered. */
export const NOTICE_MS = 2 * 60 * 60_000;

const EXPIRY_JOB = 'scheduling.expire-waitlist-offers';
/** As many as one run closes. The rest wait a minute for the next run. */
const BATCH = 200;

/** A time with a provider at a clinic that may have come free. */
export interface FreedPlace {
  clinicId: string;
  providerId: string;
  startsAt: Date;
}

/**
 * Holds free time out to the waiting list, one person at a time. Whatever makes or ends an
 * offer takes the provider's lock first (ADR 5), so a slot has one open offer and the next
 * person is chosen once.
 */
@EventConsumer('scheduling.waitlist')
export class WaitlistOffers {
  private readonly logger = new Logger(WaitlistOffers.name);

  constructor(
    private readonly db: Database,
    private readonly slots: SlotsService,
    private readonly outbox: Outbox,
  ) {}

  @OnEvent('appointment.cancelled')
  async cancelled(ctx: TenantContext, tx: Db, event: DomainEvent<'appointment.cancelled'>) {
    const { clinicId, providerId, startsAt } = event.payload;
    await this.offer(ctx, tx, { clinicId, providerId, startsAt: new Date(startsAt) });
  }

  /** A move frees the old time just as a cancellation does. */
  @OnEvent('appointment.rescheduled')
  async moved(ctx: TenantContext, tx: Db, event: DomainEvent<'appointment.rescheduled'>) {
    const { clinicId, previous } = event.payload;
    const { providerId, startsAt } = previous;
    await this.offer(ctx, tx, { clinicId, providerId, startsAt: new Date(startsAt) });
  }

  /**
   * Offers the time to the entry that has waited longest and fits: the clinic, the provider if
   * one was asked for, the dates, a patient who can still be booked there, and a slot of the
   * entry's type that is open at exactly that time. Nobody is offered the same time twice.
   * Returns the new offer's ID, or null when there is nobody to offer it to.
   */
  async offer(ctx: TenantContext, tx: Db, place: FreedPlace, now = new Date()) {
    const { clinicGroupId } = ctx;
    const { clinicId, providerId, startsAt } = place;
    if (startsAt.getTime() - now.getTime() <= NOTICE_MS) return null;
    if (!(await lockProvider(tx, clinicGroupId, providerId))) return null;
    const held = await tx.waitlistOffer.findFirst({
      where: { clinicGroupId, providerId, startsAt, status: 'offered' },
      select: { id: true },
    });
    if (held) return null;
    const clinic = await tx.clinic.findFirst({
      where: { id: clinicId, clinicGroupId },
      select: { timeZone: true },
    });
    if (!clinic) return null;
    const date = toDbDate(localDateAt(startsAt, clinic.timeZone));

    const waiting = await tx.waitlistEntry.findMany({
      where: {
        clinicGroupId,
        clinicId,
        deletedAt: null,
        OR: [{ providerId: null }, { providerId }],
        earliest: { lte: date },
        latest: { gte: date },
        type: { deletedAt: null },
        // Not someone who is deciding about another time, or who let this one go before.
        offers: { none: { OR: [{ status: 'offered' }, { providerId, startsAt }] } },
      },
      select: { id: true, patientId: true, type: { select: { minutes: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    // The search is the same for every entry whose type has the same length.
    const open = new Map<number, Awaited<ReturnType<SlotsService['find']>>>();
    for (const entry of waiting) {
      const patient = await bookableAt(tx, clinicGroupId, entry.patientId, clinicId);
      if (!patient?.active || !patient.registered) continue;
      const { minutes } = entry.type;
      if (!open.has(minutes)) {
        open.set(minutes, await this.slots.find(ctx, tx, { ...place, minutes }, now));
      }
      const slot = open.get(minutes);
      if (!slot) continue;

      const expiresAt = new Date(now.getTime() + OFFER_MS);
      const offer = await tx.waitlistOffer.create({
        data: {
          clinicGroupId,
          entryId: entry.id,
          providerId,
          startsAt,
          endsAt: new Date(slot.endsAt),
          expiresAt,
        },
        select: { id: true },
      });
      await this.outbox.publish(ctx, tx, 'waitlist.offer-made', {
        offerId: offer.id,
        entryId: entry.id,
        patientId: entry.patientId,
        clinicId,
        providerId,
        startsAt: startsAt.toISOString(),
        endsAt: slot.endsAt,
        expiresAt: expiresAt.toISOString(),
      });
      return offer.id;
    }
    return null;
  }

  /**
   * Ends an offer that is still open, and offers its time to the next in line. Answers false
   * when the offer was already answered or ended, and then nothing changes. An offer expires
   * only once its time has run out.
   */
  async close(
    ctx: TenantContext,
    tx: Db,
    offerId: string,
    status: 'declined' | 'expired' | 'withdrawn',
    now = new Date(),
  ): Promise<boolean> {
    const { clinicGroupId } = ctx;
    const offer = await tx.waitlistOffer.findFirst({
      where: { id: offerId, clinicGroupId },
      select: { providerId: true, startsAt: true, entry: { select: { clinicId: true } } },
    });
    if (!offer) return false;
    const { providerId, startsAt } = offer;
    // Before the offer's own row, in the order that making an offer takes them.
    await lockProvider(tx, clinicGroupId, providerId);
    const { count } = await tx.waitlistOffer.updateMany({
      where: {
        id: offerId,
        clinicGroupId,
        status: 'offered',
        ...(status === 'expired' && { expiresAt: { lte: now } }),
      },
      data: { status },
    });
    if (count === 0) return false;
    await this.offer(ctx, tx, { clinicId: offer.entry.clinicId, providerId, startsAt }, now);
    return true;
  }

  /** Expires the offers whose time has run out, in every clinic group, and moves on. */
  @Scheduled(EXPIRY_JOB, 60_000)
  async expireDue(now = new Date()): Promise<number> {
    const due = await this.db.unscoped.waitlistOffer.findMany({
      where: { status: 'offered', expiresAt: { lte: now } },
      select: { id: true, clinicGroupId: true },
      orderBy: { expiresAt: 'asc' },
      take: BATCH,
    });
    let expired = 0;
    for (const { id, clinicGroupId } of due) {
      const ctx = systemContext(clinicGroupId, EXPIRY_JOB);
      try {
        const closed = await this.db.transaction(ctx, (tx) =>
          this.close(ctx, tx, id, 'expired', now),
        );
        if (closed) expired += 1;
      } catch (error) {
        // One offer that fails must not keep the others open. The next run tries it again.
        this.logger.error(`Could not expire waitlist offer ${id}`, error);
      }
    }
    return expired;
  }
}
