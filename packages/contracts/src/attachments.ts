import { z } from 'zod';
import { id, instant, page, pageQuery } from './common';

/** The largest file an upload may carry. Reading stops there, before the rest arrives. */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
/** The name of the one file part in the multipart body of an upload. */
export const ATTACHMENT_FILE_FIELD = 'file';

/** What the first bytes of the file say it is. The name and the claimed type are not believed. */
export const attachmentContentType = z.enum(['application/pdf', 'image/png', 'image/jpeg']);
export type AttachmentContentType = z.infer<typeof attachmentContentType>;

export const attachmentStatus = z.enum(['active', 'void']);
export type AttachmentStatus = z.infer<typeof attachmentStatus>;

/** What is known about a file in the chart. The file itself is at `/attachments/:id/content`. */
export const attachment = z.object({
  id,
  patientId: id,
  /** As it was uploaded, without any folders. For showing, and for the download's name. */
  fileName: z.string(),
  contentType: attachmentContentType,
  sizeBytes: z.number().int(),
  status: attachmentStatus,
  uploadedAt: instant,
  /** The account that uploaded it. Only that account may void it. */
  uploadedBy: id.nullable(),
  voidedAt: instant.nullable(),
  voidedBy: id.nullable(),
  voidReason: z.string().nullable(),
});
export type Attachment = z.infer<typeof attachment>;

// POST /patients/:id/attachments. A multipart body with one part, `file`, and nothing else.
// 413 `file-too-large` past the limit, 415 `unsupported-file-type` for anything that is not
// a PDF, a PNG or a JPEG, and 400 `invalid-upload` for a body of another shape.

// GET /patients/:id/attachments

/** Newest first, the voided ones too. */
export const attachmentListResponse = page(attachment);
export const attachmentListQuery = pageQuery;

// GET /attachments/:id/content answers with the bytes, as a download: `Content-Disposition:
// attachment` and `X-Content-Type-Options: nosniff`. 410 `attachment-void` once it is voided.

// POST /attachments/:id/void. Only the person who uploaded it. The row and the file stay.
// 409 `attachment-not-active` when it is voided already.

export const voidAttachmentRequest = z.object({ reason: z.string().trim().min(1).max(500) });
export type VoidAttachmentRequest = z.infer<typeof voidAttachmentRequest>;
