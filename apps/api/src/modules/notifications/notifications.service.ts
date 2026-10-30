import { Injectable } from '@nestjs/common';
import type {
  MarkNotificationsRead,
  Notification,
  NotificationKind,
  NotificationList,
  NotificationListQuery,
  NotificationResource,
  NotificationsRead,
} from '@wardline/contracts';
import { id as uuid } from '@wardline/contracts';
import type { Db, Notification as NotificationRow, Prisma } from '@wardline/db';
import { POLICY, STAFF_ROLES, type Permission } from '@wardline/permissions';
import type { TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { forbidden, ProblemError } from '../../platform/problem';
import { StaffService } from '../clinics';

/**
 * What to tell. IDs and nothing else: the name of a patient or a detail of what happened has
 * no place here, because a notification is shown without a check on the record. The person
 * opens the record to learn more, and that is a read like any other.
 */
export interface Notice {
  kind: NotificationKind;
  resource: { type: NotificationResource; id: string };
  /** The clinic it concerns, when there is one. */
  clinicId?: string;
  /**
   * Names what happened, usually by the event's ID. Telling one person twice with one key and
   * one kind tells them once. Two kinds may share a key.
   */
  key: string;
}

/**
 * Who to tell: these accounts, or the staff who may use a permission at a clinic. Those are
 * the people whose role at that clinic carries it, and the people whose role carries it for
 * the whole group, at whichever clinic they hold it.
 */
export type Audience =
  { accountIds: readonly string[] } | { permission: Permission; clinicId: string };

function toNotification(row: NotificationRow): Notification {
  return {
    id: row.id,
    kind: row.kind as NotificationKind,
    resource: { type: row.resourceType as NotificationResource, id: row.resourceId },
    clinicId: row.clinicId,
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
  };
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly db: Database,
    private readonly staff: StaffService,
  ) {}

  /**
   * Tells people that something happened. Call it in the transaction that does the work, so
   * the two happen together, and pass the event's ID as the key when an event is the reason:
   * a repeat then adds nothing. Returns how many people were told for the first time.
   *
   * A permission reaches the staff who may use it at that clinic today. It does not reach
   * system admins, who hold no role at a clinic, nor patients. Who is told is decided now: a
   * person who loses the role later keeps the row, which names a record they can no longer
   * open (D163).
   */
  async tell(ctx: TenantContext, tx: Db, notice: Notice, to: Audience): Promise<number> {
    const accountIds = 'accountIds' in to ? to.accountIds : await this.holders(ctx, tx, to);
    const { count } = await tx.notification.createMany({
      data: [...new Set(accountIds)].map((accountId) => ({
        clinicGroupId: ctx.clinicGroupId,
        accountId,
        kind: notice.kind,
        resourceType: notice.resource.type,
        resourceId: notice.resource.id,
        clinicId: notice.clinicId ?? null,
        sourceKey: notice.key,
      })),
      skipDuplicates: true,
    });
    return count;
  }

  /** The caller's own notifications in the group they work in, newest first. */
  async list(ctx: TenantContext, query: NotificationListQuery): Promise<NotificationList> {
    const mine = this.mine(ctx);
    const [after] = query.cursor ? decodeCursor(query.cursor, 1) : [];
    if (after !== undefined && !uuid.safeParse(after).success) {
      throw new ProblemError(400, 'invalid-cursor');
    }
    const db = this.db.for(ctx);
    const rows = await db.notification.findMany({
      where: { ...mine, ...(after !== undefined && { id: { lt: after } }) },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });
    const page = toPage(rows, query.limit, (row) => [row.id]);
    return { ...page, items: page.items.map(toNotification), unread: await this.unread(ctx) };
  }

  /**
   * Marks the caller's notifications as read: the ones named, or all up to one of them. What
   * was read stays read at the time it was first read, and IDs of other people change nothing.
   */
  async markRead(ctx: TenantContext, input: MarkNotificationsRead): Promise<NotificationsRead> {
    const which = 'ids' in input ? { id: { in: input.ids } } : { id: { lte: input.upTo } };
    await this.db.for(ctx).notification.updateMany({
      where: { ...this.mine(ctx), ...which, readAt: null },
      data: { readAt: new Date() },
    });
    return { unread: await this.unread(ctx) };
  }

  private async holders(
    ctx: TenantContext,
    tx: Db,
    { permission, clinicId }: { permission: Permission; clinicId: string },
  ): Promise<string[]> {
    const here = await this.staff.accountsHolding(
      ctx,
      tx,
      rolesWith(permission, 'clinic'),
      clinicId,
    );
    const anywhere = await this.staff.accountsHolding(ctx, tx, rolesWith(permission, 'group'));
    return [...here, ...anywhere];
  }

  private unread(ctx: TenantContext): Promise<number> {
    return this.db.for(ctx).notification.count({ where: { ...this.mine(ctx), readAt: null } });
  }

  /** Only people have notifications. An API key or a job has no account to tell. */
  private mine(ctx: TenantContext): Prisma.NotificationWhereInput {
    if (!('accountId' in ctx.actor)) throw forbidden();
    return { clinicGroupId: ctx.clinicGroupId, accountId: ctx.actor.accountId };
  }
}

/** The staff roles that may use a permission at their own clinic, or in the whole group. */
function rolesWith(permission: Permission, reach: 'clinic' | 'group') {
  return STAFF_ROLES.filter((role) => POLICY[permission].reach[role] === reach);
}
