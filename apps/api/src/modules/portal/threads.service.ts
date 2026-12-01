import { Injectable } from '@nestjs/common';
import {
  id as uuid,
  MAX_THREAD_MESSAGES,
  messagesProblem,
  type ClinicThreadsQuery,
  type Message,
  type PageQuery,
  type SendMessageRequest,
  type StartThreadRequest,
  type Thread,
  type ThreadList,
  type ThreadWithMessages,
} from '@wardline/contracts';
import type { Db, Message as MessageRow, MessageThread, Prisma } from '@wardline/db';
import { canAtClinic, type Permission } from '@wardline/permissions';
import { AuditService, type AuditEntry } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { Outbox } from '../../platform/events';
import { conflict, forbidden, notFound, ProblemError, unprocessable } from '../../platform/problem';
import { PatientAccess, PatientsService } from '../patients';
import { takeNextPlace, type Side } from './threads.sql';

const THREAD = 'message-thread';

type MessagePermission = Extract<Permission, 'message:read' | 'message:send'>;
/** What every audit entry about one thread says, whatever was done to it. */
type ThreadAudit = Omit<AuditEntry, 'action' | 'outcome'>;
type Counters = Pick<
  MessageThread,
  'fromPatient' | 'fromCareTeam' | 'seenByPatient' | 'seenByCareTeam'
>;

/** Messages from the other side that this side has not been shown. */
const unreadOf = (row: Counters, side: Side) =>
  side === 'patient' ? row.fromCareTeam - row.seenByPatient : row.fromPatient - row.seenByCareTeam;

function toThread(row: MessageThread, side: Side, unread = unreadOf(row, side)): Thread {
  return {
    id: row.id,
    patientId: row.patientId,
    clinicId: row.clinicId,
    subject: row.subject,
    status: row.status,
    startedAt: row.createdAt.toISOString(),
    lastMessageAt: row.lastMessageAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
    messageCount: row.fromPatient + row.fromCareTeam,
    unread,
  };
}

function toMessage({ id, sender, body, sentAt }: MessageRow): Message {
  return { id, from: sender, body, sentAt: sentAt.toISOString() };
}

function lastOfPage(cursor: string): { at: Date; id: string } {
  const [moment = '', id = ''] = decodeCursor(cursor, 2);
  const at = new Date(moment);
  if (Number.isNaN(at.getTime()) || !uuid.safeParse(id).success) {
    throw new ProblemError(400, 'invalid-cursor');
  }
  return { at, id };
}

/** Whether the caller holds a role with this permission at the clinic of a thread. */
function worksAt({ actor }: TenantContext, permission: Permission, clinicId: string): boolean {
  const subject = subjectOf(actor);
  return subject !== null && canAtClinic(subject, permission, clinicId);
}

/**
 * Threads between a patient and the care team of one clinic, and their messages. Each method
 * that both sides use is told which side its route is for, and serves nobody else: a patient
 * holds the same two permissions as a nurse, and neither may use the other's routes.
 *
 * What a message or a subject says goes into the two tables and into the answer to whoever
 * may read the thread. Audit entries and events carry IDs only.
 */
@Injectable()
export class ThreadsService {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly patients: PatientsService,
    private readonly audit: AuditService,
    private readonly outbox: Outbox,
  ) {}

  /** The threads of the patient who is signed in, newest activity first. */
  async mine(ctx: TenantContext, query: PageQuery): Promise<ThreadList> {
    const db = this.db.for(ctx);
    const patientId = await this.patientOf(ctx, db, 'message:read');
    const grant = await this.access.require(ctx, db, patientId, 'message:read');
    const where = { clinicGroupId: ctx.clinicGroupId, patientId };
    const list = await this.list(db, 'patient', where, query);
    await this.audit.recordAlways(ctx, db, {
      action: 'message:read',
      resourceType: THREAD,
      resourceIds: list.items.map((thread) => thread.id),
      ...grant.audit,
    });
    return list;
  }

  /**
   * The threads of one clinic, for its physicians and nurses. A thread is started only at a
   * clinic where the patient is registered, so everyone the list names is a patient of the
   * clinic the caller works at.
   */
  async atClinic(
    ctx: TenantContext,
    { clinicId, status, ...query }: ClinicThreadsQuery,
  ): Promise<ThreadList> {
    const db = this.db.for(ctx);
    await this.requireSide(ctx, db, 'care_team', 'message:read');
    if (!worksAt(ctx, 'message:read', clinicId)) {
      await this.refuse(ctx, db, 'message:read', { resourceType: THREAD, clinicId });
    }
    const where = { clinicGroupId: ctx.clinicGroupId, clinicId, status };
    const list = await this.list(db, 'care_team', where, query);
    // One entry for the list, with the threads whose subjects it showed (ADR 4).
    await this.audit.recordAlways(ctx, db, {
      action: 'message:read',
      resourceType: THREAD,
      resourceIds: list.items.map((thread) => thread.id),
      clinicId,
    });
    return list;
  }

  /**
   * A new thread with its first message, at a clinic where the patient is registered. Only
   * the patient starts one.
   */
  start(ctx: TenantContext, request: StartThreadRequest): Promise<ThreadWithMessages> {
    const { clinicGroupId } = ctx;
    const { clinicId, subject, body } = request;
    return this.db.transaction(ctx, async (tx) => {
      const patientId = await this.patientOf(ctx, tx, 'message:send');
      const grant = await this.access.require(ctx, tx, patientId, 'message:send');
      // Where a patient is registered is Records' to say. Asking for no field group reads and
      // records nothing else of the patient. A clinic of another group gets the same answer
      // as one where the patient is not registered.
      const { clinics } = await this.patients.open(ctx, tx, patientId, []);
      if (!clinics.some((clinic) => clinic.id === clinicId)) {
        throw unprocessable(messagesProblem.patientNotAtClinic);
      }
      const row = await tx.messageThread.create({
        data: { clinicGroupId, patientId, clinicId, subject },
      });
      const audit = { resourceType: THREAD, resourceId: row.id, ...grant.audit, clinicId };
      const first = await this.add(ctx, tx, row, 'patient', body, audit);
      return {
        ...toThread({ ...row, fromPatient: 1, lastMessageAt: first.sentAt }, 'patient'),
        messages: [toMessage(first)],
      };
    });
  }

  /**
   * A thread with all its messages, oldest first. The read is recorded before anything else
   * happens (ADR 4), and then the reader's side has seen what was shown, and no more than that.
   */
  async read(ctx: TenantContext, side: Side, threadId: string): Promise<ThreadWithMessages> {
    const db = this.db.for(ctx);
    const { clinicGroupId } = ctx;
    const { row, audit } = await this.find(ctx, db, side, threadId, 'message:read');
    const messages = await db.message.findMany({
      where: { clinicGroupId, threadId },
      orderBy: { position: 'asc' },
    });
    await this.audit.recordAlways(ctx, db, { action: 'message:read', ...audit });

    // Counted from the messages in this answer. One that arrives meanwhile stays unread.
    const seen = messages.filter((message) => message.sender !== side).length;
    const mine = { id: row.id, clinicGroupId };
    await db.messageThread.updateMany(
      side === 'patient'
        ? { where: { ...mine, seenByPatient: { lt: seen } }, data: { seenByPatient: seen } }
        : { where: { ...mine, seenByCareTeam: { lt: seen } }, data: { seenByCareTeam: seen } },
    );
    // The answer describes what it shows, which may be one message more than `row` knew of.
    return {
      ...toThread(row, side, 0),
      messageCount: messages.length,
      lastMessageAt: (messages.at(-1)?.sentAt ?? row.lastMessageAt).toISOString(),
      messages: messages.map(toMessage),
    };
  }

  /** Adds a message to an open thread. */
  send(
    ctx: TenantContext,
    side: Side,
    threadId: string,
    { body }: SendMessageRequest,
  ): Promise<Message> {
    return this.db.transaction(ctx, async (tx) => {
      const { row, audit } = await this.find(ctx, tx, side, threadId, 'message:send');
      return toMessage(await this.add(ctx, tx, row, side, body, audit));
    });
  }

  /**
   * Closes a thread, which the care team does when nothing more is to be said in it. It
   * needs `message:send`, and has a name of its own in the audit log.
   */
  close(ctx: TenantContext, threadId: string): Promise<Thread> {
    const { clinicGroupId, actor } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const { row, audit } = await this.find(ctx, tx, 'care_team', threadId, 'message:send');
      // The condition is checked again under the row lock, behind a message that was ahead.
      const { count } = await tx.messageThread.updateMany({
        where: { id: row.id, clinicGroupId, status: 'open' },
        data: {
          status: 'closed',
          closedAt: new Date(),
          closedByAccountId: 'accountId' in actor ? actor.accountId : null,
        },
      });
      if (count === 0) throw conflict(messagesProblem.threadClosed);
      await this.audit.record(ctx, tx, { action: 'message-thread:close', ...audit });
      const closed = await tx.messageThread.findFirstOrThrow({
        where: { id: row.id, clinicGroupId },
      });
      return toThread(closed, 'care_team');
    });
  }

  /**
   * Writes one message with its audit entry and its event. Pass the transaction of the
   * request: the place in the thread is held until it ends.
   */
  private async add(
    ctx: TenantContext,
    tx: Db,
    thread: Pick<MessageThread, 'id' | 'patientId' | 'clinicId'>,
    side: Side,
    body: string,
    audit: ThreadAudit,
  ): Promise<MessageRow> {
    const { clinicGroupId, actor } = ctx;
    const place = await takeNextPlace(tx, clinicGroupId, thread.id, side);
    if (!place) throw conflict(messagesProblem.threadClosed);
    if (place.position > MAX_THREAD_MESSAGES) throw conflict(messagesProblem.threadFull);
    const message = await tx.message.create({
      data: {
        clinicGroupId,
        threadId: thread.id,
        position: place.position,
        sender: side,
        senderAccountId: 'accountId' in actor ? actor.accountId : null,
        body,
        sentAt: place.sentAt,
      },
    });
    await this.audit.record(ctx, tx, { action: 'message:send', ...audit });
    await this.outbox.publish(ctx, tx, 'message.sent', {
      threadId: thread.id,
      messageId: message.id,
      patientId: thread.patientId,
      clinicId: thread.clinicId,
      from: side,
    });
    return message;
  }

  /** One page of threads, and what is unread in all the threads that `where` describes. */
  private async list(
    db: Db,
    side: Side,
    where: Prisma.MessageThreadWhereInput,
    { cursor, limit }: PageQuery,
  ): Promise<ThreadList> {
    const after = cursor ? lastOfPage(cursor) : null;
    const rows = await db.messageThread.findMany({
      where: {
        ...where,
        ...(after && {
          OR: [
            { lastMessageAt: { lt: after.at } },
            { lastMessageAt: after.at, id: { lt: after.id } },
          ],
        }),
      },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const { _sum: sums } = await db.messageThread.aggregate({
      where,
      _sum: { fromPatient: true, fromCareTeam: true, seenByPatient: true, seenByCareTeam: true },
    });
    const found = toPage(rows, limit, (row) => [row.lastMessageAt.toISOString(), row.id]);
    return {
      items: found.items.map((row) => toThread(row, side)),
      nextCursor: found.nextCursor,
      unread: unreadOf(
        {
          fromPatient: sums.fromPatient ?? 0,
          fromCareTeam: sums.fromCareTeam ?? 0,
          seenByPatient: sums.seenByPatient ?? 0,
          seenByCareTeam: sums.seenByCareTeam ?? 0,
        },
        side,
      ),
    };
  }

  /**
   * Loads a thread and checks that the caller may use `permission` on it: on the patient,
   * through PatientAccess, and for staff at the clinic of the thread too. Reaching the patient
   * through another clinic is not enough. Every refusal is recorded.
   */
  private async find(
    ctx: TenantContext,
    db: Db,
    side: Side,
    threadId: string,
    permission: MessagePermission,
  ): Promise<{ row: MessageThread; audit: ThreadAudit }> {
    await this.requireSide(ctx, db, side, permission);
    const about = { resourceType: THREAD, resourceId: threadId };
    const row = await db.messageThread.findFirst({
      where: { id: threadId, clinicGroupId: ctx.clinicGroupId },
    });
    if (!row) {
      // A thread of another clinic group is the same 404 as none at all. The attempt is kept
      // with the ID that was asked for, and names no patient.
      await this.audit.recordAlways(ctx, db, { action: permission, ...about, outcome: 'denied' });
      throw notFound('thread');
    }
    const grant = await this.access.require(ctx, db, row.patientId, permission);
    const audit = { ...about, ...grant.audit, clinicId: row.clinicId };
    if (side === 'care_team' && !worksAt(ctx, permission, row.clinicId)) {
      await this.refuse(ctx, db, permission, audit);
    }
    return { row, audit };
  }

  /** The patient who is signed in. The portal routes work on nobody else. */
  private async patientOf(ctx: TenantContext, db: Db, permission: MessagePermission) {
    if (ctx.actor.kind === 'patient') return ctx.actor.patientId;
    return this.refuse(ctx, db, permission, { resourceType: THREAD });
  }

  /** The portal routes are for patients, and the others for staff. */
  private async requireSide(ctx: TenantContext, db: Db, side: Side, permission: MessagePermission) {
    const kind = side === 'patient' ? 'patient' : 'staff';
    if (ctx.actor.kind !== kind) await this.refuse(ctx, db, permission, { resourceType: THREAD });
  }

  private async refuse(
    ctx: TenantContext,
    db: Db,
    action: MessagePermission,
    about: ThreadAudit,
  ): Promise<never> {
    await this.audit.recordAlways(ctx, db, { action, ...about, outcome: 'denied' });
    throw forbidden();
  }
}
