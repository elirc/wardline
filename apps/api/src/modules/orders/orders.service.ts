import { Injectable } from '@nestjs/common';
import {
  id as uuid,
  type CancelOrder,
  type DraftOrder,
  type Order,
  type Page,
  type PageQuery,
  type RewriteOrder,
  type SignOrder,
} from '@wardline/contracts';
import type { Db } from '@wardline/db';
import { grantFor, type Permission } from '@wardline/permissions';
import { PatientAccess, type PatientGrant } from '../patients';
import { VisitsService } from '../visits';
import { AuditService } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { ProblemError } from '../../platform/problem';
import { ORDER_PARTS, toOrder, type OrderRow } from './order-views';
import { lockOrder } from './orders.sql';
import { attempt, ok, refused, type Result } from './result';
import { canBecome } from './transitions';

const accountOf = ({ actor }: TenantContext) => ('accountId' in actor ? actor.accountId : null);

/** Whether a staff member holds the permission at this clinic, and not only at another. */
function holdsAt({ actor }: TenantContext, permission: Permission, clinicId: string): boolean {
  const subject = subjectOf(actor);
  if (!subject) return false;
  const grant = grantFor(subject, permission);
  return grant.group || grant.clinicIds.includes(clinicId);
}

/** The ID of the last order of the page before. */
function lastOfPage(cursor: string): Result<string> {
  try {
    const [last = ''] = decodeCursor(cursor, 1);
    if (uuid.safeParse(last).success) return ok(last);
  } catch (error) {
    if (!(error instanceof ProblemError)) throw error;
  }
  return refused('invalid-cursor');
}

/**
 * Other domains answer by throwing, and have recorded the refusal by then. The refusals that
 * Orders can meet there become answers here, like every other reason of this module.
 */
async function answered<T>(work: Promise<T>): Promise<Result<T>> {
  try {
    return ok(await work);
  } catch (error) {
    const code = error instanceof ProblemError ? error.code : null;
    if (code === 'forbidden' || code === 'patient-not-found' || code === 'visit-not-found') {
      return refused(code);
    }
    throw error;
  }
}

interface StatusChange {
  permission: 'order:sign' | 'order:cancel';
  to: 'signed' | 'cancelled';
  /** The version the caller was shown. */
  version: number;
  cancelledReason?: string;
}

/**
 * Keeps prescriptions and lab requests as they were typed, from the draft to the signature.
 * Every method answers a `Result`. Nothing here reads a line of an order.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly visits: VisitsService,
    private readonly audit: AuditService,
    private readonly outbox: Outbox,
  ) {}

  /** Writes a draft for an open visit, at the clinic of the visit. */
  async draft(ctx: TenantContext, visitId: string, input: DraftOrder): Promise<Result<Order>> {
    const { clinicGroupId } = ctx;
    const account = accountOf(ctx);
    // An order names the person who wrote it, so a job cannot write one.
    if (!account) return refused('forbidden');

    // Records reads on a connection of its own, so the visit is asked for before the transaction.
    const visit = await answered(this.visits.read(ctx, visitId));
    if (!visit.ok) return visit;
    const { patientId, clinicId, status } = visit.value;

    return attempt(this.db, ctx, async (tx) => {
      const grant = await this.reach(ctx, tx, patientId, 'order:draft');
      if (!grant.ok) return grant;
      const here = await this.atClinic(ctx, tx, 'order:draft', clinicId, grant.value);
      if (!here.ok) return here;
      if (status !== 'open') return refused('visit-not-open');

      const { id } = await tx.order.create({
        data: {
          clinicGroupId,
          visitId,
          patientId,
          clinicId,
          kind: input.kind,
          orderedByAccountId: account,
        },
        select: { id: true },
      });
      await this.writeLines(tx, clinicGroupId, id, input);
      const row = await tx.order.findFirstOrThrow({
        where: { id, clinicGroupId },
        include: ORDER_PARTS,
      });
      await this.recordChange(ctx, tx, 'order:draft', row, grant.value);
      return ok(toOrder(row));
    });
  }

  /** Replaces what a draft says. Anybody who may draft at the clinic may rewrite a draft there. */
  async rewrite(ctx: TenantContext, orderId: string, input: RewriteOrder): Promise<Result<Order>> {
    const { clinicGroupId } = ctx;
    return attempt(this.db, ctx, async (tx) => {
      const found = await this.find(ctx, tx, orderId, 'order:draft', { atItsClinic: true });
      if (!found.ok) return found;
      const locked = await lockOrder(tx, clinicGroupId, orderId);
      if (!locked) return refused('order-not-found');
      if (locked.version !== input.version) return refused('outdated-version');
      if (locked.status !== 'draft') return refused('invalid-transition');

      await tx.prescriptionItem.deleteMany({ where: { clinicGroupId, orderId } });
      await tx.labOrderItem.deleteMany({ where: { clinicGroupId, orderId } });
      await this.writeLines(tx, clinicGroupId, orderId, input);
      const row = await tx.order.update({
        where: { id: orderId, clinicGroupId },
        data: { kind: input.kind, version: { increment: 1 } },
        include: ORDER_PARTS,
      });
      await this.recordChange(ctx, tx, 'order:draft', row, found.value.grant);
      return ok(toOrder(row));
    });
  }

  /** A physician puts their name to a draft as it stands, and `order.signed` goes out with it. */
  sign(ctx: TenantContext, orderId: string, { version }: SignOrder): Promise<Result<Order>> {
    return this.change(ctx, orderId, { permission: 'order:sign', to: 'signed', version });
  }

  /** The order stays on record as cancelled, with who and why. */
  cancel(ctx: TenantContext, orderId: string, input: CancelOrder): Promise<Result<Order>> {
    const { version, reason } = input;
    return this.change(ctx, orderId, {
      permission: 'order:cancel',
      to: 'cancelled',
      version,
      cancelledReason: reason,
    });
  }

  /** One order with its lines, for whoever reaches the patient. */
  async read(ctx: TenantContext, orderId: string): Promise<Result<Order>> {
    const db = this.db.for(ctx);
    const found = await this.find(ctx, db, orderId, 'order:read');
    if (!found.ok) return found;
    const { row, grant } = found.value;
    await this.audit.recordAlways(ctx, db, {
      action: 'order:read',
      resourceType: 'order',
      resourceId: row.id,
      ...grant.audit,
    });
    return ok(toOrder(row));
  }

  /** One patient's orders from every clinic and in every status, newest first. */
  async forPatient(
    ctx: TenantContext,
    patientId: string,
    { cursor, limit }: PageQuery,
  ): Promise<Result<Page<Order>>> {
    const { clinicGroupId } = ctx;
    const db = this.db.for(ctx);
    const grant = await this.reach(ctx, db, patientId, 'order:read');
    if (!grant.ok) return grant;
    const after = cursor ? lastOfPage(cursor) : null;
    if (after && !after.ok) return after;

    const rows = await db.order.findMany({
      where: { clinicGroupId, patientId, ...(after && { id: { lt: after.value } }) },
      include: ORDER_PARTS,
      // IDs are uuidv7, so this is the order in which they were drafted.
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const found = toPage(rows, limit, (row) => [row.id]);
    // One entry for the list, with the orders it showed (ADR 4).
    await this.audit.recordAlways(ctx, db, {
      action: 'order:read',
      resourceType: 'order',
      resourceIds: found.items.map((row) => row.id),
      ...grant.value.audit,
    });
    return ok({ nextCursor: found.nextCursor, items: found.items.map(toOrder) });
  }

  /** One change of status, with the row lock held from the check to the write. */
  private async change(
    ctx: TenantContext,
    orderId: string,
    { permission, to, version, cancelledReason }: StatusChange,
  ): Promise<Result<Order>> {
    const { clinicGroupId } = ctx;
    const account = accountOf(ctx);
    if (!account) return refused('forbidden');

    return attempt(this.db, ctx, async (tx) => {
      const found = await this.find(ctx, tx, orderId, permission, { atItsClinic: true });
      if (!found.ok) return found;
      const locked = await lockOrder(tx, clinicGroupId, orderId);
      if (!locked) return refused('order-not-found');
      if (locked.version !== version) return refused('outdated-version');
      // The diagram also lets an acknowledged order be cancelled. That needs the partner to be
      // told, which comes with sending (WL-42). Until then only a draft is cancelled here.
      const allowed = to === 'cancelled' ? locked.status === 'draft' : canBecome(locked.status, to);
      if (!allowed) return refused('invalid-transition');

      const now = new Date();
      const row = await tx.order.update({
        where: { id: orderId, clinicGroupId },
        data: {
          status: to,
          version: { increment: 1 },
          ...(to === 'signed'
            ? { signedByAccountId: account, signedAt: now }
            : { cancelledByAccountId: account, cancelledAt: now, cancelledReason }),
        },
        include: ORDER_PARTS,
      });
      await this.recordChange(ctx, tx, permission, row, found.value.grant);
      if (to === 'signed') {
        const { visitId, clinicId, patientId, kind } = row;
        const signed = { orderId, visitId, clinicId, patientId, kind };
        await this.outbox.publish(ctx, tx, 'order.signed', signed);
      }
      return ok(toOrder(row));
    });
  }

  /**
   * Loads an order and asks whether the caller may use `permission` on its patient. A change
   * also needs the permission at the clinic of the order. An order in another clinic group is
   * the same answer as none at all.
   */
  private async find(
    ctx: TenantContext,
    db: Db,
    orderId: string,
    permission: Permission,
    { atItsClinic = false } = {},
  ): Promise<Result<{ row: OrderRow; grant: PatientGrant }>> {
    const row = await db.order.findFirst({
      where: { id: orderId, clinicGroupId: ctx.clinicGroupId },
      include: ORDER_PARTS,
    });
    if (!row) return refused('order-not-found');
    const grant = await this.reach(ctx, db, row.patientId, permission);
    if (!grant.ok) return grant;
    if (atItsClinic) {
      const here = await this.atClinic(ctx, db, permission, row.clinicId, grant.value, row.id);
      if (!here.ok) return here;
    }
    return ok({ row, grant: grant.value });
  }

  private reach(
    ctx: TenantContext,
    db: Db,
    patientId: string,
    permission: Permission,
  ): Promise<Result<PatientGrant>> {
    return answered(this.access.require(ctx, db, patientId, permission));
  }

  /**
   * An order is written, signed and cancelled at the clinic of its visit. Reaching the patient
   * through another clinic is enough to read it, and not to change it. The refusal is recorded
   * with the patient.
   */
  private async atClinic(
    ctx: TenantContext,
    db: Db,
    permission: Permission,
    clinicId: string,
    grant: PatientGrant,
    orderId?: string,
  ): Promise<Result<null>> {
    if (holdsAt(ctx, permission, clinicId)) return ok(null);
    await this.audit.recordAlways(ctx, db, {
      action: permission,
      resourceType: 'order',
      resourceId: orderId,
      ...grant.audit,
      clinicId,
      outcome: 'denied',
    });
    return refused('forbidden');
  }

  private async writeLines(tx: Db, clinicGroupId: string, orderId: string, input: DraftOrder) {
    const of = { clinicGroupId, orderId };
    if (input.kind === 'prescription') {
      const data = input.items.map((item, position) => ({ ...of, position, ...item }));
      await tx.prescriptionItem.createMany({ data });
    } else {
      const data = input.items.map((item, position) => ({ ...of, position, ...item }));
      await tx.labOrderItem.createMany({ data });
    }
  }

  /** The audit entry of a change, in its transaction, under the clinic of the order. */
  private recordChange(
    ctx: TenantContext,
    tx: Db,
    action: Permission,
    row: OrderRow,
    grant: PatientGrant,
  ) {
    return this.audit.record(ctx, tx, {
      action,
      resourceType: 'order',
      resourceId: row.id,
      ...grant.audit,
      clinicId: row.clinicId,
    });
  }
}
