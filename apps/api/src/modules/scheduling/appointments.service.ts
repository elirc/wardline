import { Injectable } from '@nestjs/common';
import {
  id as uuid,
  schedulingProblem,
  type Appointment,
  type AppointmentStatus,
  type BookAppointment,
  type CancelAppointment,
  type Page,
  type PageQuery,
  type RescheduleAppointment,
  type Schedule,
  type ScheduleQuery,
} from '@wardline/contracts';
import type { Db } from '@wardline/db';
import type { EventType } from '@wardline/events';
import type { Permission } from '@wardline/permissions';
import { dayBounds, localDateAt } from '@wardline/time';
import { PatientAccess, type PatientGrant } from '../patients';
import { AuditService, type AuditAction } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { conflict, forbidden, notFound, ProblemError, unprocessable } from '../../platform/problem';
import { grantOf, reaches } from './access';
import {
  APPOINTMENT_PARTS,
  toAppointment,
  toEvent,
  toScheduled,
  type AppointmentRow,
} from './appointment-views';
import { bookableAt, Directory } from './directory';
import { lockAppointment, lockIdempotencyKey, type LockedAppointment } from './scheduling.sql';
import { SlotReservations } from './slot-reservations';
import { canBecome } from './transitions';

const KEY = /^[\x21-\x7e]{1,200}$/;

const accountOf = ({ actor }: TenantContext) => ('accountId' in actor ? actor.accountId : null);

/** Where the page before ended: the start and the ID of its last appointment. */
function lastOfPage(cursor: string): { startsAt: Date; id: string } {
  const [moment = '', id = ''] = decodeCursor(cursor, 2);
  const startsAt = new Date(moment);
  if (Number.isNaN(startsAt.getTime()) || !uuid.safeParse(id).success) {
    throw new ProblemError(400, 'invalid-cursor');
  }
  return { startsAt, id };
}

/**
 * Once the start has passed, an appointment that was not checked in was missed. It can be
 * checked in late or recorded as a no-show, and nothing else, so the no-show is not hidden.
 */
const notStarted = (now: Date) => (appointment: LockedAppointment) => {
  if (appointment.startsAt <= now) throw conflict(schedulingProblem.invalidTransition);
};

interface StatusChange {
  permission: Permission;
  /** What the audit log calls it, when that is not the permission. */
  action?: AuditAction;
  to: AppointmentStatus;
  /** The version the caller was shown. Without one, a repeat of the same change is no error. */
  version?: number;
  cancelledReason?: string;
  event?: Extract<EventType, 'appointment.cancelled' | 'appointment.no-show'>;
  /** A rule of this change alone, checked with the row lock held. */
  check?(appointment: LockedAppointment, timeZone: string): void;
}

/** Books appointments, moves them, and follows them to the day. */
/** What another domain learns about an appointment that still stands. */
export interface StandingAppointment {
  patientId: string;
  clinicId: string;
  startsAt: Date;
  /** The clinic's IANA zone. */
  timeZone: string;
}

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly audit: AuditService,
    private readonly outbox: Outbox,
    private readonly slots: SlotReservations,
    private readonly directory: Directory,
  ) {}

  /**
   * Books a slot for a patient. The key makes a repeated request safe: the second one answers
   * with the appointment the first one made. People must send one. Jobs need none, because
   * the platform already delivers each event to a consumer once.
   */
  async book(
    ctx: TenantContext,
    input: BookAppointment,
    idempotencyKey?: string,
    now = new Date(),
  ): Promise<Appointment> {
    const { clinicGroupId } = ctx;
    const { patientId, clinicId, providerId, typeId } = input;
    const account = accountOf(ctx);
    const key = account ? idempotencyKey : undefined;
    if (account && (!key || !KEY.test(key))) {
      throw new ProblemError(400, 'invalid-request', undefined, [
        { path: 'Idempotency-Key', message: 'Send a header of 1 to 200 printable characters' },
      ]);
    }
    const startsAt = new Date(input.startsAt);

    return this.db.transaction(ctx, async (tx) => {
      const grant = await this.access.require(ctx, tx, patientId, 'appointment:book');
      await this.requireClinic(ctx, tx, 'appointment:book', clinicId, grant);

      if (account && key) {
        await lockIdempotencyKey(tx, clinicGroupId, account, key);
        const earlier = await tx.appointment.findFirst({
          where: { clinicGroupId, bookedByAccountId: account, idempotencyKey: key },
          include: APPOINTMENT_PARTS,
        });
        if (earlier) {
          const same =
            earlier.patientId === patientId &&
            earlier.clinicId === clinicId &&
            earlier.providerId === providerId &&
            earlier.typeId === typeId &&
            earlier.startsAt.getTime() === startsAt.getTime();
          if (!same) throw conflict(schedulingProblem.keyReused);
          await this.recordRead(ctx, tx, earlier, grant);
          return toAppointment(earlier);
        }
      }

      const type = await tx.appointmentType.findFirst({
        where: { id: typeId, clinicGroupId, deletedAt: null },
        select: { minutes: true, patientBookable: true },
      });
      if (!type) throw notFound('appointment-type');
      if (ctx.actor.kind === 'patient' && !type.patientBookable) {
        throw unprocessable(schedulingProblem.notBookableOnline);
      }
      const patient = await bookableAt(tx, clinicGroupId, patientId, clinicId);
      if (!patient?.active) throw unprocessable(schedulingProblem.patientNotActive);
      // Everyone who sees this clinic's day can then also open the patient's record.
      if (!patient.registered) throw unprocessable(schedulingProblem.patientNotAtClinic);

      const endsAt = new Date(startsAt.getTime() + type.minutes * 60_000);
      const slot = await this.slots.reserveSlot(
        ctx,
        tx,
        { providerId, clinicId, startsAt, endsAt },
        now,
      );
      const row = await this.slots.fill(ctx, tx, slot, { patientId, typeId, idempotencyKey: key });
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

  /**
   * Moves an appointment to another time, another provider or both, at the same clinic. The
   * answer is a new appointment, and the old one is cancelled in the same transaction.
   */
  async reschedule(
    ctx: TenantContext,
    appointmentId: string,
    { version, providerId, startsAt: start }: RescheduleAppointment,
    now = new Date(),
  ): Promise<Appointment> {
    return this.db.transaction(ctx, async (tx) => {
      const { row: old, grant } = await this.find(ctx, tx, appointmentId, 'appointment:reschedule');
      if (ctx.actor.kind === 'patient' && !old.type.patientBookable) {
        throw unprocessable(schedulingProblem.notBookableOnline);
      }
      // A move writes a new appointment, so the record has to be one that can be booked.
      const patient = await bookableAt(tx, ctx.clinicGroupId, old.patientId, old.clinicId);
      if (!patient?.active) throw unprocessable(schedulingProblem.patientNotActive);
      const startsAt = new Date(start);
      // The length that was booked, whatever the type says today.
      const endsAt = new Date(startsAt.getTime() + old.endsAt.getTime() - old.startsAt.getTime());
      const slot = await this.slots.reserveSlot(
        ctx,
        tx,
        {
          providerId,
          clinicId: old.clinicId,
          startsAt,
          endsAt,
          ignore: { appointmentId, version },
        },
        now,
      );
      const row = await this.slots.fill(ctx, tx, slot);
      await this.audit.record(ctx, tx, {
        action: 'appointment:reschedule',
        resourceType: 'appointment',
        resourceId: old.id,
        resourceIds: [old.id, row.id],
        ...grant.audit,
        clinicId: old.clinicId,
      });
      await this.outbox.publish(ctx, tx, 'appointment.rescheduled', {
        ...toEvent(row),
        previous: {
          appointmentId: old.id,
          providerId: old.providerId,
          startsAt: old.startsAt.toISOString(),
          endsAt: old.endsAt.toISOString(),
        },
      });
      return toAppointment(row);
    });
  }

  /** Until the start. After it, the appointment was held or missed, and says so. */
  cancel(
    ctx: TenantContext,
    appointmentId: string,
    { version, reason }: CancelAppointment,
    now = new Date(),
  ): Promise<Appointment> {
    return this.change(ctx, appointmentId, {
      permission: 'appointment:cancel',
      to: 'cancelled',
      version,
      cancelledReason: reason,
      event: 'appointment.cancelled',
      check: notStarted(now),
    });
  }

  /** The patient is coming. Whoever may book may say so, until the start. */
  confirm(ctx: TenantContext, appointmentId: string, now = new Date()): Promise<Appointment> {
    return this.change(ctx, appointmentId, {
      permission: 'appointment:book',
      action: 'appointment:confirm',
      to: 'confirmed',
      check: notStarted(now),
    });
  }

  /** The patient did not come. Only after the start, by the people who check patients in. */
  noShow(ctx: TenantContext, appointmentId: string, now = new Date()): Promise<Appointment> {
    return this.change(ctx, appointmentId, {
      permission: 'appointment:check-in',
      action: 'appointment:no-show',
      to: 'no_show',
      event: 'appointment.no-show',
      check: ({ startsAt }) => {
        if (now < startsAt) throw unprocessable(schedulingProblem.notStartedYet);
      },
    });
  }

  /**
   * The patient has arrived. From the first moment of the appointment's day at the clinic, and
   * also after its start. Nothing takes a check-in back, so the day before is refused: it is
   * most likely the wrong row.
   */
  checkIn(ctx: TenantContext, appointmentId: string, now = new Date()): Promise<Appointment> {
    return this.change(ctx, appointmentId, {
      permission: 'appointment:check-in',
      to: 'checked_in',
      check: ({ startsAt }, timeZone) => {
        const day = dayBounds(localDateAt(startsAt, timeZone), timeZone);
        if (now < day.start) throw unprocessable(schedulingProblem.tooEarlyToCheckIn);
      },
    });
  }

  /**
   * For Records, which opens and completes the visit of an appointment. Takes the row lock in
   * the caller's transaction and says where the appointment stands. It checks no access and
   * writes no audit entry: the caller checks its own permission on the patient, and records
   * what it does. Whoever also locks a visit takes this lock first.
   */
  async hold(ctx: TenantContext, tx: Db, appointmentId: string): Promise<LockedAppointment> {
    if (!this.db.inTransaction(tx)) throw new Error('hold needs the transaction of the change');
    const locked = await lockAppointment(tx, ctx.clinicGroupId, appointmentId);
    if (!locked) throw notFound('appointment');
    return locked;
  }

  /**
   * The visit of a checked-in appointment was completed, so the appointment is too. Runs in
   * the transaction that completes the visit, and shares its fate. The caller passes the
   * appointment it already locked with `hold`, so the lock is taken once and the type says it
   * was taken first. Records has checked `visit:complete`, which is also what the audit entry
   * here is called.
   */
  async complete(
    ctx: TenantContext,
    tx: Db,
    locked: LockedAppointment,
    audit: PatientGrant['audit'],
  ): Promise<void> {
    if (!canBecome(locked.status, 'completed')) {
      throw conflict(schedulingProblem.invalidTransition);
    }
    await tx.appointment.update({
      where: { id: locked.id, clinicGroupId: ctx.clinicGroupId },
      data: { status: 'completed', version: { increment: 1 } },
    });
    await this.audit.record(ctx, tx, {
      action: 'visit:complete',
      resourceType: 'appointment',
      resourceId: locked.id,
      ...audit,
      clinicId: locked.clinicId,
    });
  }

  /** One appointment, for a person to look at. The read is recorded. */
  async read(ctx: TenantContext, appointmentId: string): Promise<Appointment> {
    const db = this.db.for(ctx);
    const { row, grant } = await this.find(ctx, db, appointmentId, 'appointment:read');
    await this.recordRead(ctx, db, row, grant);
    return toAppointment(row);
  }

  /**
   * The appointment while it still waits for the patient, which is while it is booked or
   * confirmed, and null otherwise or for an ID that is no appointment of this group. For other
   * domains that have a rule to apply, such as "send no reminder for a cancelled appointment".
   * It checks no access and records nothing, because the answer decides something and is not
   * shown to anyone. To show an appointment to a person, use `read`.
   */
  async standing(
    ctx: TenantContext,
    tx: Db,
    appointmentId: string,
  ): Promise<StandingAppointment | null> {
    const row = await tx.appointment.findFirst({
      where: {
        id: appointmentId,
        clinicGroupId: ctx.clinicGroupId,
        status: { in: ['booked', 'confirmed'] },
      },
      select: {
        patientId: true,
        clinicId: true,
        startsAt: true,
        clinic: { select: { timeZone: true } },
      },
    });
    if (!row) return null;
    const { clinic, ...appointment } = row;
    return { ...appointment, timeZone: clinic.timeZone };
  }

  /** A clinic's appointments on some days, for the day and week views. Staff only. */
  async schedule(ctx: TenantContext, query: ScheduleQuery): Promise<Schedule> {
    const { clinicId, providerId, from, to } = query;
    const db = this.db.for(ctx);
    // A patient holds this permission for their own appointments, which is not a clinic's day.
    if (!reaches(grantOf(ctx, 'appointment:read'), clinicId)) {
      await this.audit.recordAlways(ctx, db, {
        action: 'appointment:read',
        resourceType: 'appointment',
        clinicId,
        outcome: 'denied',
      });
      throw forbidden();
    }
    const timeZone = await this.directory.zoneOf(ctx, db, clinicId);
    const rows = await db.appointment.findMany({
      where: {
        clinicId,
        providerId,
        startsAt: { gte: dayBounds(from, timeZone).start, lt: dayBounds(to, timeZone).end },
      },
      include: APPOINTMENT_PARTS,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    // One entry for the list, with the patients whose names it showed (ADR 4).
    await this.audit.recordAlways(ctx, db, {
      action: 'appointment:read',
      resourceType: 'patient',
      resourceIds: [...new Set(rows.map((row) => row.patientId))],
      clinicId,
    });
    return { timeZone, items: rows.map(toScheduled) };
  }

  /**
   * One patient's appointments, newest first. Staff see those at the clinics where they hold
   * a role that may read appointments.
   */
  async forPatient(
    ctx: TenantContext,
    patientId: string,
    { cursor, limit }: PageQuery,
  ): Promise<Page<Appointment>> {
    const { clinicGroupId } = ctx;
    const db = this.db.for(ctx);
    const grant = await this.access.require(ctx, db, patientId, 'appointment:read');
    const reach = grantOf(ctx, 'appointment:read');
    const clinics =
      ctx.actor.kind !== 'staff' || reach.group ? undefined : { in: [...reach.clinicIds] };

    const after = cursor ? lastOfPage(cursor) : null;
    const rows = await db.appointment.findMany({
      where: {
        clinicGroupId,
        patientId,
        clinicId: clinics,
        ...(after && {
          OR: [
            { startsAt: { lt: after.startsAt } },
            { startsAt: after.startsAt, id: { lt: after.id } },
          ],
        }),
      },
      include: APPOINTMENT_PARTS,
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const found = toPage(rows, limit, (row) => [row.startsAt.toISOString(), row.id]);
    await this.audit.recordAlways(ctx, db, {
      action: 'appointment:read',
      resourceType: 'appointment',
      resourceIds: found.items.map((row) => row.id),
      ...grant.audit,
    });
    return { nextCursor: found.nextCursor, items: found.items.map(toAppointment) };
  }

  /** One change of status, with the row lock held from the check to the write. */
  private change(
    ctx: TenantContext,
    appointmentId: string,
    { permission, action = permission, to, version, cancelledReason, event, check }: StatusChange,
  ): Promise<Appointment> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const { row, grant } = await this.find(ctx, tx, appointmentId, permission);
      const locked = await lockAppointment(tx, clinicGroupId, appointmentId);
      if (!locked) throw notFound('appointment');
      if (version !== undefined && locked.version !== version) {
        throw conflict(schedulingProblem.versionConflict);
      }
      if (version === undefined && locked.status === to) {
        // It has already happened. `row` may have been read just before it did.
        const current = locked.version === row.version ? row : await this.load(tx, ctx, row.id);
        await this.recordRead(ctx, tx, current, grant);
        return toAppointment(current);
      }
      if (!canBecome(locked.status, to)) throw conflict(schedulingProblem.invalidTransition);
      check?.(locked, row.clinic.timeZone);

      const changed = await tx.appointment.update({
        where: { id: appointmentId, clinicGroupId },
        data: { status: to, cancelledReason, version: { increment: 1 } },
        include: APPOINTMENT_PARTS,
      });
      await this.audit.record(ctx, tx, {
        action,
        resourceType: 'appointment',
        resourceId: appointmentId,
        ...grant.audit,
        clinicId: changed.clinicId,
      });
      if (event) await this.outbox.publish(ctx, tx, event, toEvent(changed));
      return toAppointment(changed);
    });
  }

  /**
   * Loads an appointment and checks that the caller may use `permission` on it: on the
   * patient, through PatientAccess, and for staff at the clinic of the appointment too.
   */
  private async find(ctx: TenantContext, db: Db, appointmentId: string, permission: Permission) {
    const row = await this.load(db, ctx, appointmentId);
    const grant = await this.access.require(ctx, db, row.patientId, permission);
    await this.requireClinic(ctx, db, permission, row.clinicId, grant, appointmentId);
    return { row, grant };
  }

  /** An appointment in another clinic group is the same 404 as none at all. */
  private async load(db: Db, ctx: TenantContext, appointmentId: string): Promise<AppointmentRow> {
    const row = await db.appointment.findFirst({
      where: { id: appointmentId, clinicGroupId: ctx.clinicGroupId },
      include: APPOINTMENT_PARTS,
    });
    if (!row) throw notFound('appointment');
    return row;
  }

  /**
   * Staff work with appointments at the clinics where their role allows it. Reaching the
   * patient through another clinic is not enough. The refusal is recorded with the patient.
   */
  private async requireClinic(
    ctx: TenantContext,
    db: Db,
    permission: Permission,
    clinicId: string,
    grant: PatientGrant,
    appointmentId?: string,
  ) {
    if (ctx.actor.kind !== 'staff' || reaches(grantOf(ctx, permission), clinicId)) return;
    await this.audit.recordAlways(ctx, db, {
      action: permission,
      resourceType: 'appointment',
      resourceId: appointmentId,
      ...grant.audit,
      clinicId,
      outcome: 'denied',
    });
    throw forbidden();
  }

  private recordRead(ctx: TenantContext, db: Db, row: AppointmentRow, grant: PatientGrant) {
    return this.audit.recordAlways(ctx, db, {
      action: 'appointment:read',
      resourceType: 'appointment',
      resourceId: row.id,
      ...grant.audit,
      clinicId: row.clinicId,
    });
  }
}
