import { Injectable } from '@nestjs/common';
import {
  id as uuid,
  visitProblem,
  type AppointmentVisit,
  type CompleteVisit,
  type OpenVisit,
  type Page,
  type PageQuery,
  type ServiceCodeLine,
  type Visit,
} from '@wardline/contracts';
import type { Db, Prisma, Visit as VisitRow } from '@wardline/db';
import { canAtClinic, type Permission } from '@wardline/permissions';
import { PatientAccess, type PatientGrant } from '../patients';
import { AppointmentsService } from '../scheduling';
import { AuditService } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { conflict, forbidden, notFound, ProblemError, unprocessable } from '../../platform/problem';
import { hasSignedNote } from './signed-notes';
import { lockVisit, shareVisit, type SharedVisit } from './visits.sql';

const accountOf = ({ actor }: TenantContext) => ('accountId' in actor ? actor.accountId : null);

const codesOf = (row: VisitRow) => row.serviceCodes as ServiceCodeLine[];

/** Fields are named one by one, so a new column is not shown by accident. */
const toVisit = (row: VisitRow): Visit => ({
  id: row.id,
  appointmentId: row.appointmentId,
  patientId: row.patientId,
  clinicId: row.clinicId,
  providerId: row.providerId,
  status: row.status,
  openedAt: row.openedAt.toISOString(),
  completedAt: row.completedAt?.toISOString() ?? null,
  serviceCodes: codesOf(row),
  version: row.version,
});

/** The same services in the same quantities, in any order. */
function sameCodes(a: readonly ServiceCodeLine[], b: readonly ServiceCodeLine[]): boolean {
  const key = (lines: readonly ServiceCodeLine[]) =>
    lines
      .map(({ code, quantity }) => `${code} ${quantity}`)
      .sort()
      .join('|');
  return key(a) === key(b);
}

/** Opens the visit of a checked-in appointment, shows visits, and completes them. */
@Injectable()
export class VisitsService {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly appointments: AppointmentsService,
    private readonly audit: AuditService,
    private readonly outbox: Outbox,
  ) {}

  /**
   * Opens the visit of a checked-in appointment. Each appointment has one visit: a second
   * call answers with it, whoever opened it. The appointment's lock makes two calls at the
   * same moment wait for each other.
   */
  async open(ctx: TenantContext, { appointmentId }: OpenVisit, now = new Date()): Promise<Visit> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const appointment = await this.appointments.hold(ctx, tx, appointmentId);
      const { patientId, clinicId, providerId } = appointment;
      const grant = await this.access.require(ctx, tx, patientId, 'visit:open');
      await this.requireClinic(ctx, tx, 'visit:open', clinicId, grant);

      const existing = await tx.visit.findFirst({ where: { clinicGroupId, appointmentId } });
      if (existing) {
        await this.recordRead(ctx, tx, grant, { resourceId: existing.id });
        return toVisit(existing);
      }
      if (appointment.status !== 'checked_in') throw unprocessable(visitProblem.notCheckedIn);

      const visit = await tx.visit.create({
        data: {
          clinicGroupId,
          patientId,
          appointmentId,
          clinicId,
          providerId,
          openedAt: now,
          openedByAccountId: accountOf(ctx),
        },
      });
      await this.keepInHistory(ctx, tx, visit, { after: { status: 'open' } });
      await this.audit.record(ctx, tx, {
        action: 'visit:open',
        resourceType: 'visit',
        resourceId: visit.id,
        ...grant.audit,
        clinicId,
      });
      return toVisit(visit);
    });
  }

  /**
   * One visit, for whoever reaches the patient. Other domains and their jobs call it too, to
   * ask what a visit was for.
   */
  async read(ctx: TenantContext, visitId: string): Promise<Visit> {
    const db = this.db.for(ctx);
    const { row, grant } = await this.find(ctx, db, visitId, 'visit:read');
    await this.recordRead(ctx, db, grant, { resourceId: row.id });
    return toVisit(row);
  }

  /** One patient's visits at every clinic, newest first. */
  async forPatient(
    ctx: TenantContext,
    patientId: string,
    { cursor, limit }: PageQuery,
  ): Promise<Page<Visit>> {
    const { clinicGroupId } = ctx;
    const db = this.db.for(ctx);
    const grant = await this.access.require(ctx, db, patientId, 'visit:read');
    const [before] = cursor ? decodeCursor(cursor, 1) : [];
    if (before !== undefined && !uuid.safeParse(before).success) {
      throw new ProblemError(400, 'invalid-cursor');
    }
    // IDs are uuidv7, so their order is the order in which the visits were opened.
    const rows = await db.visit.findMany({
      where: { clinicGroupId, patientId, ...(before && { id: { lt: before } }) },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const found = toPage(rows, limit, (row) => [row.id]);
    await this.recordRead(ctx, db, grant, { resourceIds: found.items.map((row) => row.id) });
    return { nextCursor: found.nextCursor, items: found.items.map(toVisit) };
  }

  /**
   * Whether the patient of an appointment is being seen or has been, for whoever may read the
   * appointment. Scheduling decides that, and records the read of the appointment.
   */
  async ofAppointment(ctx: TenantContext, appointmentId: string): Promise<AppointmentVisit> {
    await this.appointments.read(ctx, appointmentId);
    const db = this.db.for(ctx);
    const row = await db.visit.findFirst({
      where: { clinicGroupId: ctx.clinicGroupId, appointmentId },
    });
    if (!row) throw notFound('visit');
    await this.audit.recordAlways(ctx, db, {
      action: 'appointment:read',
      resourceType: 'visit',
      resourceId: row.id,
      patientId: row.patientId,
      clinicId: row.clinicId,
    });
    return {
      id: row.id,
      appointmentId: row.appointmentId,
      status: row.status,
      openedAt: row.openedAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    };
  }

  /**
   * For another module that attaches a row to a visit, such as an order. It runs in that
   * module's transaction, takes a share lock on the visit so a completion in flight waits and
   * this waits for one, and refuses a visit that is no longer open. It returns the patient and
   * the clinic to copy. It checks no access: the caller has already checked its own permission
   * on the patient. Whoever locks a visit this way holds no earlier lock, so the order of
   * locks (appointment, then visit) is kept.
   */
  async lockOpen(ctx: TenantContext, tx: Db, visitId: string): Promise<SharedVisit> {
    if (!this.db.inTransaction(tx)) throw new Error('lockOpen needs the transaction of the change');
    const visit = await shareVisit(tx, ctx.clinicGroupId, visitId);
    if (!visit) throw notFound('visit');
    if (visit.status !== 'open') throw conflict(visitProblem.notOpen);
    return visit;
  }

  /**
   * Completes a visit that has a signed note. The visit, its appointment, the history, the
   * audit entries and `visit.completed` are written in one transaction, or none of them is.
   * A repeat with the same service codes answers with the completed visit and writes nothing
   * but the read.
   */
  async complete(
    ctx: TenantContext,
    visitId: string,
    { version, serviceCodes }: CompleteVisit,
    now = new Date(),
  ): Promise<Visit> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const { row, grant } = await this.find(ctx, tx, visitId, 'visit:complete');
      await this.requireClinic(ctx, tx, 'visit:complete', row.clinicId, grant, visitId);

      // The appointment first, then the visit, as everywhere. `row` was read without a lock.
      const appointment = await this.appointments.hold(ctx, tx, row.appointmentId);
      const locked = await lockVisit(tx, clinicGroupId, visitId);
      if (!locked) throw notFound('visit');
      if (locked.status === 'completed') {
        const current = locked.version === row.version ? row : await this.load(ctx, tx, visitId);
        if (!sameCodes(codesOf(current), serviceCodes)) {
          throw conflict(visitProblem.alreadyCompleted);
        }
        await this.recordRead(ctx, tx, grant, { resourceId: visitId });
        return toVisit(current);
      }
      if (locked.version !== version) throw conflict(visitProblem.outdatedVersion);
      if (!(await hasSignedNote(tx, clinicGroupId, visitId))) {
        throw unprocessable(visitProblem.noSignedNote);
      }

      await this.appointments.complete(ctx, tx, appointment, grant.audit);
      const completed = await tx.visit.update({
        where: { id: visitId, clinicGroupId },
        data: {
          status: 'completed',
          completedAt: now,
          completedByAccountId: accountOf(ctx),
          serviceCodes,
          version: { increment: 1 },
        },
      });
      await this.keepInHistory(ctx, tx, completed, {
        before: { status: 'open' },
        after: { status: 'completed', serviceCodes },
      });
      await this.audit.record(ctx, tx, {
        action: 'visit:complete',
        resourceType: 'visit',
        resourceId: visitId,
        ...grant.audit,
        clinicId: completed.clinicId,
      });
      await this.outbox.publish(ctx, tx, 'visit.completed', {
        visitId,
        appointmentId: completed.appointmentId,
        clinicId: completed.clinicId,
        patientId: completed.patientId,
        providerId: completed.providerId,
        serviceCodes,
        appointmentStartsAt: appointment.startsAt.toISOString(),
        openedAt: completed.openedAt.toISOString(),
        completedAt: now.toISOString(),
      });
      return toVisit(completed);
    });
  }

  /** Loads a visit and checks that the caller may use `permission` on its patient. */
  private async find(ctx: TenantContext, db: Db, visitId: string, permission: Permission) {
    const row = await this.load(ctx, db, visitId);
    const grant = await this.access.require(ctx, db, row.patientId, permission);
    return { row, grant };
  }

  /** A visit in another clinic group is the same 404 as none at all. */
  private async load(ctx: TenantContext, db: Db, visitId: string): Promise<VisitRow> {
    const row = await db.visit.findFirst({
      where: { id: visitId, clinicGroupId: ctx.clinicGroupId },
    });
    if (!row) throw notFound('visit');
    return row;
  }

  /**
   * Staff open and complete visits at the clinics where their role allows it. Reaching the
   * patient through another clinic is enough to read a visit, and not to write one. The
   * refusal is recorded with the patient.
   */
  private async requireClinic(
    ctx: TenantContext,
    db: Db,
    permission: Permission,
    clinicId: string,
    grant: PatientGrant,
    visitId?: string,
  ) {
    // A job acts for the whole group. Staff pass with the role at the clinic. Anybody else is
    // refused here, and does not lean on an earlier check to be safe.
    if (ctx.actor.kind === 'system') return;
    const subject = subjectOf(ctx.actor);
    if (subject && canAtClinic(subject, permission, clinicId)) return;
    await this.audit.recordAlways(ctx, db, {
      action: permission,
      resourceType: 'visit',
      resourceId: visitId,
      ...grant.audit,
      clinicId,
      outcome: 'denied',
    });
    throw forbidden();
  }

  /** One entry for what was shown: a visit, or the visits of a list (ADR 4). */
  private recordRead(
    ctx: TenantContext,
    db: Db,
    grant: PatientGrant,
    shown: { resourceId: string } | { resourceIds: string[] },
  ) {
    return this.audit.recordAlways(ctx, db, {
      action: 'visit:read',
      resourceType: 'visit',
      ...shown,
      ...grant.audit,
    });
  }

  /** The patient's history shows when a visit was opened and completed, under `visits`. */
  private async keepInHistory(
    ctx: TenantContext,
    tx: Db,
    visit: VisitRow,
    change: { before?: Prisma.InputJsonObject; after: Prisma.InputJsonObject },
  ) {
    await tx.patientRecordVersion.create({
      data: {
        clinicGroupId: ctx.clinicGroupId,
        patientId: visit.patientId,
        entityType: 'visit',
        entityId: visit.id,
        fieldGroup: 'visits',
        changedBy: accountOf(ctx),
        ...change,
      },
    });
  }
}
