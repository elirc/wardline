import { Injectable } from '@nestjs/common';
import {
  schedulingProblem,
  type Appointment,
  type JoinWaitlist,
  type Waitlist,
  type WaitlistEntry,
  type WaitlistOffer,
  type WaitlistQuery,
} from '@wardline/contracts';
import { Prisma, type Db } from '@wardline/db';
import { localDateAt, localTimeAt } from '@wardline/time';
import { PatientAccess, type PatientGrant } from '../patients';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { conflict, forbidden, notFound, ProblemError, unprocessable } from '../../platform/problem';
import { grantOf, reaches } from './access';
import { APPOINTMENT_PARTS, toAppointment, toEvent } from './appointment-views';
import { fromDbDate, toDbDate } from './columns';
import { bookableAt, Directory, PATIENT_LABEL } from './directory';
import { insertIfPlaceLeft } from './scheduling.sql';
import { SlotsService } from './slots.service';
import { WaitlistOffers } from './waitlist-offers';

const MANAGE = 'waitlist:manage';
const ENTRY = 'waitlist-entry';
const OFFER = 'waitlist-offer';

const OFFER_PARTS = {
  entry: {
    select: {
      id: true,
      patientId: true,
      clinicId: true,
      typeId: true,
      clinic: { select: { timeZone: true } },
    },
  },
} satisfies Prisma.WaitlistOfferInclude;
type OfferRow = Prisma.WaitlistOfferGetPayload<{ include: typeof OFFER_PARTS }>;

const accountOf = ({ actor }: TenantContext) => ('accountId' in actor ? actor.accountId : null);

function toOffer(row: Omit<OfferRow, 'entry'>, clinicId: string, timeZone: string): WaitlistOffer {
  return {
    id: row.id,
    entryId: row.entryId,
    clinicId,
    timeZone,
    providerId: row.providerId,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    localDate: localDateAt(row.startsAt, timeZone),
    localTime: localTimeAt(row.startsAt, timeZone),
    expiresAt: row.expiresAt.toISOString(),
    status: row.status,
  };
}

/** The waiting list of a clinic, and the answers to the offers it makes. */
@Injectable()
export class WaitlistService {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly audit: AuditService,
    private readonly outbox: Outbox,
    private readonly slots: SlotsService,
    private readonly offers: WaitlistOffers,
    private readonly directory: Directory,
  ) {}

  /** Puts a patient on a clinic's list. Staff do it for a patient, or patients for themselves. */
  async join(ctx: TenantContext, input: JoinWaitlist, now = new Date()): Promise<WaitlistEntry> {
    const { clinicGroupId } = ctx;
    const { patientId, clinicId, typeId, providerId } = input;
    return this.db.transaction(ctx, async (tx) => {
      const grant = await this.access.require(ctx, tx, patientId, MANAGE);
      await this.requireClinic(ctx, tx, clinicId, grant);
      const timeZone = await this.directory.zoneOf(ctx, tx, clinicId);
      if (input.latest < localDateAt(now, timeZone)) {
        const fields = [{ path: 'latest', message: 'Must not be in the past at the clinic' }];
        throw new ProblemError(400, 'invalid-request', undefined, fields);
      }
      const type = await tx.appointmentType.findFirst({
        where: { id: typeId, clinicGroupId, deletedAt: null },
        select: { patientBookable: true },
      });
      if (!type) throw notFound('appointment-type');
      if (ctx.actor.kind === 'patient' && !type.patientBookable) {
        throw unprocessable(schedulingProblem.notBookableOnline);
      }
      if (providerId) {
        const provider = await tx.provider.findFirst({
          where: { id: providerId, clinicGroupId },
          select: { id: true },
        });
        if (!provider) throw notFound('provider');
      }
      // The same rules as a booking, since an offer becomes one.
      const patient = await bookableAt(tx, clinicGroupId, patientId, clinicId);
      if (!patient?.active) throw unprocessable(schedulingProblem.patientNotActive);
      if (!patient.registered) throw unprocessable(schedulingProblem.patientNotAtClinic);

      const waiting = await tx.waitlistEntry.findFirst({
        where: { clinicGroupId, patientId, clinicId, typeId, deletedAt: null },
        select: { id: true },
      });
      if (waiting) throw conflict(schedulingProblem.alreadyWaiting);
      const row = await tx.waitlistEntry
        .create({
          data: {
            clinicGroupId,
            patientId,
            clinicId,
            typeId,
            providerId: providerId ?? null,
            earliest: toDbDate(input.earliest),
            latest: toDbDate(input.latest),
            createdByAccountId: accountOf(ctx),
          },
          include: { patient: { select: PATIENT_LABEL } },
        })
        .catch((error: unknown) => {
          // Two requests at once: the database allows one waiting entry of a kind.
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            throw conflict(schedulingProblem.alreadyWaiting);
          }
          throw error;
        });
      await this.audit.record(ctx, tx, {
        action: MANAGE,
        resourceType: ENTRY,
        resourceId: row.id,
        ...grant.audit,
        clinicId,
      });
      return this.toEntry(row, timeZone, null);
    });
  }

  /** A clinic's list, longest wait first. A patient gets their own entries there. */
  async list(ctx: TenantContext, { clinicId }: WaitlistQuery, now = new Date()): Promise<Waitlist> {
    const { clinicGroupId, actor } = ctx;
    const db = this.db.for(ctx);
    const own = actor.kind === 'patient' ? actor.patientId : undefined;
    if (own) {
      await this.access.require(ctx, db, own, MANAGE);
    } else if (!reaches(grantOf(ctx, MANAGE), clinicId)) {
      await this.audit.recordAlways(ctx, db, {
        action: MANAGE,
        resourceType: ENTRY,
        clinicId,
        outcome: 'denied',
      });
      throw forbidden();
    }
    const timeZone = await this.directory.zoneOf(ctx, db, clinicId);
    const rows = await db.waitlistEntry.findMany({
      where: { clinicGroupId, clinicId, patientId: own, deletedAt: null },
      include: {
        patient: { select: PATIENT_LABEL },
        offers: { where: { status: 'offered', expiresAt: { gt: now } } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    // One entry for the list, with the patients whose names it showed (ADR 4).
    await this.audit.recordAlways(ctx, db, {
      action: MANAGE,
      resourceType: 'patient',
      resourceIds: [...new Set(rows.map((row) => row.patientId))],
      clinicId,
    });
    return { items: rows.map((row) => this.toEntry(row, timeZone, row.offers[0] ?? null)) };
  }

  /** Takes an entry off the list, and withdraws its open offer. A repeat changes nothing. */
  async remove(ctx: TenantContext, entryId: string, now = new Date()): Promise<void> {
    const { clinicGroupId } = ctx;
    await this.db.transaction(ctx, async (tx) => {
      const entry = await tx.waitlistEntry.findFirst({
        where: { id: entryId, clinicGroupId },
        include: { offers: { where: { status: 'offered' }, select: { id: true } } },
      });
      if (!entry) throw notFound(ENTRY);
      const grant = await this.access.require(ctx, tx, entry.patientId, MANAGE);
      await this.requireClinic(ctx, tx, entry.clinicId, grant, entryId);
      if (entry.deletedAt) return;
      // The time goes to the next in line, who is never this entry: it was offered it before.
      for (const { id } of entry.offers) await this.offers.close(ctx, tx, id, 'withdrawn', now);
      await tx.waitlistEntry.update({ where: { id: entryId }, data: { deletedAt: now } });
      await this.audit.record(ctx, tx, {
        action: MANAGE,
        resourceType: ENTRY,
        resourceId: entryId,
        ...grant.audit,
        clinicId: entry.clinicId,
      });
    });
  }

  /** One offer. Jobs may call it too, to ask whether an offer is still open. */
  async offer(ctx: TenantContext, offerId: string): Promise<WaitlistOffer> {
    const { row } = await this.find(ctx, this.db.for(ctx), offerId);
    return toOffer(row, row.entry.clinicId, row.entry.clinic.timeZone);
  }

  /**
   * Books the offered time for the patient who was offered it. The offer is taken once, the
   * time must still be open in the slot search, and the appointment, the audit entry and
   * `appointment.booked` are written in one transaction.
   */
  async accept(ctx: TenantContext, offerId: string, now = new Date()): Promise<Appointment> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const { row: offer, grant } = await this.find(ctx, tx, offerId);
      const { patientId, clinicId, typeId } = offer.entry;
      // Whoever changes the status first has the offer. A second answer finds it closed.
      const { count } = await tx.waitlistOffer.updateMany({
        where: { id: offerId, clinicGroupId, status: 'offered', expiresAt: { gt: now } },
        data: { status: 'accepted' },
      });
      if (count === 0) throw conflict(schedulingProblem.offerNotOpen);

      const patient = await bookableAt(tx, clinicGroupId, patientId, clinicId);
      if (!patient?.active) throw unprocessable(schedulingProblem.patientNotActive);
      if (!patient.registered) throw unprocessable(schedulingProblem.patientNotAtClinic);

      // Hours, exceptions and bookings may have changed since the offer was made.
      const { providerId, startsAt, endsAt } = offer;
      const minutes = (endsAt.getTime() - startsAt.getTime()) / 60_000;
      const slot = await this.slots.find(ctx, tx, { clinicId, providerId, minutes, startsAt }, now);
      const appointmentId =
        slot &&
        (await insertIfPlaceLeft(tx, clinicGroupId, {
          patientId,
          typeId,
          clinicId,
          providerId,
          startsAt,
          endsAt,
          capacity: slot.capacity,
          bookedByAccountId: accountOf(ctx),
        }));
      // Nothing is kept then, the answer to the offer included. It runs out in its own time.
      if (!appointmentId) throw conflict(schedulingProblem.slotTaken);

      await tx.waitlistOffer.update({ where: { id: offerId }, data: { appointmentId } });
      await tx.waitlistEntry.update({ where: { id: offer.entry.id }, data: { deletedAt: now } });
      const row = await tx.appointment.findFirstOrThrow({
        where: { id: appointmentId, clinicGroupId },
        include: APPOINTMENT_PARTS,
      });
      await this.audit.record(ctx, tx, {
        action: 'appointment:book',
        resourceType: 'appointment',
        resourceId: row.id,
        ...grant.audit,
        clinicId,
      });
      await this.outbox.publish(ctx, tx, 'appointment.booked', toEvent(row));
      return toAppointment(row);
    });
  }

  /** Lets the time go to the next in line. The entry stays on the list for other times. */
  async decline(ctx: TenantContext, offerId: string, now = new Date()): Promise<WaitlistOffer> {
    return this.db.transaction(ctx, async (tx) => {
      const { row, grant } = await this.find(ctx, tx, offerId);
      const { clinicId, clinic } = row.entry;
      if (!(await this.offers.close(ctx, tx, offerId, 'declined', now))) {
        throw conflict(schedulingProblem.offerNotOpen);
      }
      await this.audit.record(ctx, tx, {
        action: MANAGE,
        resourceType: OFFER,
        resourceId: offerId,
        ...grant.audit,
        clinicId,
      });
      return toOffer({ ...row, status: 'declined' }, clinicId, clinic.timeZone);
    });
  }

  /**
   * Loads an offer and checks that the caller may answer it: for the patient, through
   * PatientAccess, and for staff at the clinic of the entry too. An offer in another clinic
   * group is the same 404 as none at all.
   */
  private async find(ctx: TenantContext, db: Db, offerId: string) {
    const row = await db.waitlistOffer.findFirst({
      where: { id: offerId, clinicGroupId: ctx.clinicGroupId },
      include: OFFER_PARTS,
    });
    if (!row) throw notFound(OFFER);
    const grant = await this.access.require(ctx, db, row.entry.patientId, MANAGE);
    await this.requireClinic(ctx, db, row.entry.clinicId, grant, offerId, OFFER);
    return { row, grant };
  }

  /** Staff manage the list of the clinics where their role allows it. A refusal is recorded. */
  private async requireClinic(
    ctx: TenantContext,
    db: Db,
    clinicId: string,
    grant: PatientGrant,
    resourceId?: string,
    resourceType = ENTRY,
  ) {
    if (ctx.actor.kind !== 'staff' || reaches(grantOf(ctx, MANAGE), clinicId)) return;
    await this.audit.recordAlways(ctx, db, {
      action: MANAGE,
      resourceType,
      resourceId,
      ...grant.audit,
      clinicId,
      outcome: 'denied',
    });
    throw forbidden();
  }

  private toEntry(
    row: Prisma.WaitlistEntryGetPayload<{ include: { patient: { select: typeof PATIENT_LABEL } } }>,
    timeZone: string,
    offer: Omit<OfferRow, 'entry'> | null,
  ): WaitlistEntry {
    return {
      id: row.id,
      clinicId: row.clinicId,
      patient: {
        id: row.patient.id,
        name: `${row.patient.givenName} ${row.patient.familyName}`,
        recordNumber: row.patient.recordNumber,
      },
      typeId: row.typeId,
      providerId: row.providerId,
      earliest: fromDbDate(row.earliest),
      latest: fromDbDate(row.latest),
      createdAt: row.createdAt.toISOString(),
      offer: offer && toOffer(offer, row.clinicId, timeZone),
    };
  }
}
