import { Injectable } from '@nestjs/common';
import { schedulingProblem } from '@wardline/contracts';
import type { AppointmentSource, Db } from '@wardline/db';
import { localDateAt, slotsInBlock, weekdayOf } from '@wardline/time';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { conflict, notFound, unprocessable } from '../../platform/problem';
import { APPOINTMENT_PARTS, type AppointmentRow } from './appointment-views';
import { endFromDbTime, fromDbTime, toDbDate } from './columns';
import { Directory } from './directory';
import {
  countPlacesTaken,
  lockAppointment,
  lockProvider,
  type LockedAppointment,
  type LockedProvider,
} from './scheduling.sql';
import { isUpcoming } from './transitions';

/** Slots start on a five-minute grid, counted from the start of the provider's hours. */
const GRID_MINUTES = 5;
const MAX_MINUTES = 24 * 60;

/** What the old appointment says after a move. The new one points back at it. */
export const MOVED = 'Moved to another time';

export interface SlotRequest {
  providerId: string;
  clinicId: string;
  startsAt: Date;
  endsAt: Date;
  /**
   * The appointment that is being moved into the slot. It gives its own place up, so it does
   * not count against the slot. `version` is the one the caller was shown: if the appointment
   * has changed since, nothing is reserved.
   */
  ignore?: { appointmentId: string; version: number };
}

/** Who the appointment is for, when a slot is filled by a new booking and not by a move. */
export interface NewBooking {
  patientId: string;
  typeId: string;
  /** Where the booking came from. A move is not a booking, and `fill` marks it by itself. */
  source: Exclude<AppointmentSource, 'moved'>;
  idempotencyKey?: string;
}

declare const reserved: unique symbol;

/**
 * A place in a provider's day that is held until the transaction ends. Only `reserveSlot`
 * makes one, and `fill` takes each one once.
 */
export interface ReservedSlot extends Readonly<Omit<SlotRequest, 'ignore'>> {
  readonly [reserved]: true;
  /** The appointment that moves here, with its row lock held. */
  readonly moving?: Readonly<LockedAppointment>;
}

/** The slots that are reserved and not yet filled, with the transaction that holds each. */
const open = new WeakMap<ReservedSlot, Db>();

const accountOf = ({ actor }: TenantContext) => ('accountId' in actor ? actor.accountId : null);

/**
 * The only way to take a provider's time (ADR 5). `reserveSlot` checks the slot and holds it,
 * and `fill` writes the appointment. Both need the same transaction, and nothing else in the
 * application creates an appointment or moves one.
 */
@Injectable()
export class SlotReservations {
  constructor(
    private readonly db: Database,
    private readonly directory: Directory,
  ) {}

  /**
   * Holds a slot until the transaction ends, or says why it cannot be had: 422
   * `outside-availability` when the provider does not work then, 409 `slot-taken` when every
   * place is gone. It checks nothing about the patient or the caller, which is the caller's
   * part. A second provider is involved when an appointment moves between two, and then both
   * are locked, lower ID first, so two moves that cross wait for each other.
   */
  async reserveSlot(
    ctx: TenantContext,
    tx: Db,
    request: SlotRequest,
    now = new Date(),
  ): Promise<ReservedSlot> {
    // Outside a transaction the lock would be gone before the appointment is written.
    if (!this.db.inTransaction(tx)) {
      throw new Error('reserveSlot needs the transaction that will write the appointment');
    }
    const { clinicGroupId } = ctx;
    const { providerId, clinicId, startsAt, endsAt, ignore } = request;

    // Read without a lock, only to learn which providers to lock. A provider never changes
    // on an appointment, so this cannot go out of date.
    const from = ignore
      ? await tx.appointment.findFirst({
          where: { id: ignore.appointmentId, clinicGroupId },
          select: { providerId: true },
        })
      : null;
    if (ignore && !from) throw notFound('appointment');

    const involved = [...new Set([providerId, ...(from ? [from.providerId] : [])])].sort();
    let provider: LockedProvider | null = null;
    for (const id of involved) {
      const locked = await lockProvider(tx, clinicGroupId, id);
      if (id === providerId) provider = locked;
    }
    if (!provider) throw notFound('provider');

    const moving = ignore ? await lockAppointment(tx, clinicGroupId, ignore.appointmentId) : null;
    if (ignore) {
      if (!moving) throw notFound('appointment');
      if (moving.version !== ignore.version) throw conflict(schedulingProblem.versionConflict);
      // Once the start has passed, the appointment was held or missed. It is not moved.
      if (!isUpcoming(moving.status) || moving.startsAt <= now) {
        throw conflict(schedulingProblem.invalidTransition);
      }
    }

    const outside = () => unprocessable(schedulingProblem.outsideAvailability);
    const minutes = (endsAt.getTime() - startsAt.getTime()) / 60_000;
    if (!Number.isInteger(minutes) || minutes <= 0 || minutes > MAX_MINUTES) throw outside();
    if (startsAt <= now) throw outside();

    const zone = await this.directory.zoneOf(ctx, tx, clinicId);
    const date = localDateAt(startsAt, zone);

    // Hours stay in the table when Clinics ends or changes someone's role. Slot search asks
    // the same question for each date, so the two agree on who can be booked.
    if (!(await this.directory.isBookable(ctx, tx, providerId, clinicId, date))) throw outside();

    const blocks = await tx.providerAvailability.findMany({
      where: {
        clinicGroupId,
        providerId,
        clinicId,
        weekday: weekdayOf(date),
        deletedAt: null,
        validFrom: { lte: toDbDate(date) },
        OR: [{ validTo: null }, { validTo: { gte: toDbDate(date) } }],
      },
    });
    // The time package decides what fits a block, so that a clock change means the same
    // here as in slot search: nothing in the hour that is skipped, and a repeated hour once.
    const block = blocks.find((row) =>
      slotsInBlock({
        date,
        zone,
        startsLocal: fromDbTime(row.startsLocal),
        endsLocal: endFromDbTime(row.endsLocal),
        durationMinutes: minutes,
        stepMinutes: GRID_MINUTES,
      }).some((slot) => slot.startsAt.getTime() === startsAt.getTime()),
    );
    if (!block) throw outside();

    const away = await tx.availabilityException.findFirst({
      where: {
        clinicGroupId,
        providerId,
        // One that is for another clinic only does not count here.
        OR: [{ clinicId }, { allClinics: true }],
        deletedAt: null,
        startsAt: { lt: endsAt },
        endsAt: { gt: startsAt },
      },
      select: { id: true },
    });
    if (away) throw outside();

    const taken = await countPlacesTaken(
      tx,
      clinicGroupId,
      providerId,
      { startsAt, endsAt },
      moving?.id,
    );
    if (taken >= block.capacity) throw conflict(schedulingProblem.slotTaken);

    const slot = {
      providerId,
      clinicId,
      startsAt,
      endsAt,
      ...(moving && { moving }),
    } as ReservedSlot;
    open.set(slot, tx);
    return slot;
  }

  /**
   * Writes the appointment into a reserved slot, in the transaction that reserved it. A slot
   * that an appointment moves into takes the patient and the type from that appointment, and
   * cancels it in the same step. Any other slot needs to be told who it is for.
   */
  async fill(
    ctx: TenantContext,
    tx: Db,
    slot: ReservedSlot,
    booking?: NewBooking,
  ): Promise<AppointmentRow> {
    if (open.get(slot) !== tx) {
      throw new Error('This slot was not reserved in this transaction, or is already filled');
    }
    const { moving } = slot;
    const who = moving ?? booking;
    if (!who || (moving && booking)) {
      throw new Error('A move takes its patient from the appointment, and a new booking names one');
    }
    open.delete(slot);
    const { clinicGroupId } = ctx;

    if (moving) {
      await tx.appointment.update({
        where: { id: moving.id, clinicGroupId },
        data: { status: 'cancelled', cancelledReason: MOVED, version: { increment: 1 } },
      });
    }
    // eslint-disable-next-line no-restricted-syntax -- the one place: the slot is reserved
    return tx.appointment.create({
      data: {
        clinicGroupId,
        patientId: who.patientId,
        typeId: who.typeId,
        clinicId: slot.clinicId,
        providerId: slot.providerId,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        // The two go together, and the database checks that they do.
        source: booking?.source ?? 'moved',
        rescheduledFromId: moving?.id ?? null,
        bookedByAccountId: accountOf(ctx),
        idempotencyKey: booking?.idempotencyKey ?? null,
      },
      include: APPOINTMENT_PARTS,
    });
  }
}
