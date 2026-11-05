import { createHash } from 'node:crypto';
import type { ReadStream } from 'node:fs';
import { Injectable, Logger } from '@nestjs/common';
import {
  id as uuid,
  type Attachment,
  type AttachmentContentType,
  type Page,
  type PageQuery,
  type VoidAttachmentRequest,
} from '@wardline/contracts';
import type { Attachment as AttachmentRow, Db } from '@wardline/db';
import type { Permission } from '@wardline/permissions';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { conflict, forbidden, notFound, ProblemError, unprocessable } from '../../platform/problem';
import { AttachmentFiles } from './attachment-files';
import { contentTypeOf, displayNameOf } from './attachment-type';
import { PatientAccess, type PatientGrant } from './patient-access';
import { accountOf } from './record-changes';

/** One uploaded file, as the upload interceptor hands it over. */
export interface UploadedBytes {
  /** The name the sender gave. Shown to people, and trusted for nothing. */
  originalname: string;
  buffer: Buffer;
}

export interface AttachmentContent {
  fileName: string;
  contentType: string;
  sizeBytes: number;
  stream: ReadStream;
}

function attachmentOf(row: AttachmentRow): Attachment {
  const { id, patientId, fileName, sizeBytes, status, uploadedBy } = row;
  return {
    id,
    patientId,
    fileName,
    contentType: row.contentType as AttachmentContentType,
    sizeBytes,
    status,
    uploadedAt: row.createdAt.toISOString(),
    uploadedBy,
    voidedAt: row.voidedAt?.toISOString() ?? null,
    voidedBy: row.voidedBy,
    voidReason: row.voidReason,
  };
}

/** Files in a patient's chart. The rows are here, and the bytes are in `AttachmentFiles`. */
@Injectable()
export class AttachmentsService {
  private readonly logger = new Logger(AttachmentsService.name);

  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly audit: AuditService,
    private readonly files: AttachmentFiles,
  ) {}

  /** What is known about each file of one patient, newest first, the voided ones too. */
  async list(
    ctx: TenantContext,
    patientId: string,
    { cursor, limit }: PageQuery,
  ): Promise<Page<Attachment>> {
    const db = this.db.for(ctx);
    const grant = await this.access.require(ctx, db, patientId, 'attachment:read');
    const [before] = cursor ? decodeCursor(cursor, 1) : [];
    if (before !== undefined && !uuid.safeParse(before).success) {
      throw new ProblemError(400, 'invalid-cursor');
    }
    const rows = await db.attachment.findMany({
      where: { patientId, ...(before && { id: { lt: before } }) },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const { items, nextCursor } = toPage(rows, limit, (row) => [row.id]);
    await this.audit.record(ctx, db, {
      action: 'attachment:read',
      resourceType: 'attachment',
      resourceIds: items.map((row) => row.id),
      ...grant.audit,
    });
    return { items: items.map(attachmentOf), nextCursor };
  }

  /**
   * Keeps one file. Its type is read from its content. The file is written first and the row
   * second, so a row always has its file, and the file is removed again if the row, its
   * history or its audit entry was not written.
   */
  async upload(
    ctx: TenantContext,
    patientId: string,
    file: UploadedBytes | undefined,
  ): Promise<Attachment> {
    const { clinicGroupId } = ctx;
    const db = this.db.for(ctx);
    const grant = await this.access.require(ctx, db, patientId, 'attachment:create');
    const patient = await db.patient.findUniqueOrThrow({ where: { id: patientId } });
    if (patient.status !== 'active') throw unprocessable('patient-inactive');
    if (!file) throw new ProblemError(400, 'invalid-upload');
    const contentType = contentTypeOf(file.buffer);
    if (!contentType) throw new ProblemError(415, 'unsupported-file-type');

    const fileName = displayNameOf(file.originalname, contentType);
    const sizeBytes = file.buffer.length;
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const uploadedBy = accountOf(ctx);
    const storageKey = this.files.newKey(clinicGroupId);
    await this.files.put(storageKey, file.buffer);
    try {
      return await this.db.transaction(ctx, async (tx) => {
        const row = await tx.attachment.create({
          data: {
            clinicGroupId,
            patientId,
            fileName,
            contentType,
            sizeBytes,
            sha256,
            storageKey,
            uploadedBy,
          },
        });
        await tx.patientRecordVersion.create({
          data: {
            clinicGroupId,
            patientId,
            entityType: 'attachment',
            entityId: row.id,
            fieldGroup: 'attachments',
            changedBy: uploadedBy,
            after: { fileName, contentType, sizeBytes, status: row.status },
          },
        });
        await this.audit.record(ctx, tx, {
          action: 'attachment:create',
          resourceType: 'attachment',
          resourceId: row.id,
          ...grant.audit,
        });
        return attachmentOf(row);
      });
    } catch (error) {
      await this.removeUnlessKept(ctx, storageKey);
      throw error;
    }
  }

  /**
   * After a failed upload. A transaction can throw although it committed, for instance when
   * the connection breaks while the commit is being confirmed. The row is then there, and
   * removing its file would leave the chart with an attachment that cannot be opened. So the
   * file goes only when we can see that no row points to it. If we cannot tell, it stays: a
   * file nobody points to is wasted space, and the log names it.
   */
  private async removeUnlessKept(ctx: TenantContext, storageKey: string): Promise<void> {
    const { clinicGroupId } = ctx;
    try {
      const row = await this.db
        .for(ctx)
        .attachment.findFirst({ where: { clinicGroupId, storageKey }, select: { id: true } });
      if (row) {
        this.logger.warn({ msg: 'an upload failed after its row was saved', storageKey });
        return;
      }
      await this.files.remove(storageKey);
    } catch {
      this.logger.error({ msg: 'a file may have been left without a row', storageKey });
    }
  }

  /**
   * The file itself. The patient is checked as for every other route, and the read is on
   * record before the first byte leaves.
   */
  async content(ctx: TenantContext, attachmentId: string): Promise<AttachmentContent> {
    const db = this.db.for(ctx);
    const { row, grant } = await this.find(ctx, db, attachmentId, 'attachment:read');
    if (row.status !== 'active') throw new ProblemError(410, 'attachment-void');
    await this.audit.record(ctx, db, {
      action: 'attachment:read',
      resourceType: 'attachment',
      resourceId: row.id,
      ...grant.audit,
    });
    const { fileName, contentType, sizeBytes } = row;
    return { fileName, contentType, sizeBytes, stream: await this.files.read(row.storageKey) };
  }

  /** Takes a file off the chart. Only its uploader may. The row and the file both stay. */
  async void(
    ctx: TenantContext,
    attachmentId: string,
    { reason }: VoidAttachmentRequest,
  ): Promise<Attachment> {
    const { clinicGroupId } = ctx;
    return this.db.transaction(ctx, async (tx) => {
      const { row, grant } = await this.find(ctx, tx, attachmentId, 'attachment:void');
      const { patientId } = row;
      const voidedBy = accountOf(ctx);
      // The matrix says `own`: the clinic was checked above, and this is the other half.
      if (ctx.actor.kind !== 'system' && row.uploadedBy !== voidedBy) {
        await this.audit.recordAlways(ctx, tx, {
          action: 'attachment:void',
          resourceType: 'attachment',
          resourceId: row.id,
          outcome: 'denied',
          ...grant.audit,
        });
        throw forbidden();
      }

      // Somebody may have voided it since the read above. Then no row matches any more.
      const { count } = await tx.attachment.updateMany({
        where: { id: row.id, status: 'active' },
        data: { status: 'void', voidedBy, voidedAt: new Date(), voidReason: reason },
      });
      if (count === 0) throw conflict('attachment-not-active');
      await tx.patientRecordVersion.create({
        data: {
          clinicGroupId,
          patientId,
          entityType: 'attachment',
          entityId: row.id,
          fieldGroup: 'attachments',
          changedBy: voidedBy,
          before: { status: row.status },
          after: { status: 'void', voidReason: reason },
        },
      });
      await this.audit.record(ctx, tx, {
        action: 'attachment:void',
        resourceType: 'attachment',
        resourceId: row.id,
        ...grant.audit,
      });
      return attachmentOf(await tx.attachment.findUniqueOrThrow({ where: { id: row.id } }));
    });
  }

  /**
   * One attachment and the caller's access to its patient. An ID that is no attachment of
   * the caller's clinic group is a 404, on record as the ID that was asked for.
   */
  private async find(
    ctx: TenantContext,
    db: Db,
    attachmentId: string,
    permission: Permission,
  ): Promise<{ row: AttachmentRow; grant: PatientGrant }> {
    const row = await db.attachment.findFirst({
      where: { id: attachmentId, clinicGroupId: ctx.clinicGroupId },
    });
    if (!row) {
      await this.audit.recordAlways(ctx, db, {
        action: permission,
        resourceType: 'attachment',
        resourceId: attachmentId,
        outcome: 'denied',
      });
      throw notFound('attachment');
    }
    return { row, grant: await this.access.require(ctx, db, row.patientId, permission) };
  }
}
