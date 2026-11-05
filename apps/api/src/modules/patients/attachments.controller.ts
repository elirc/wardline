import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  Injectable,
  PayloadTooLargeException,
  Post,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ATTACHMENT_FILE_FIELD,
  ATTACHMENT_MAX_BYTES,
  attachmentListQuery,
  voidAttachmentRequest,
  type PageQuery,
  type VoidAttachmentRequest,
} from '@wardline/contracts';
import type { Response } from 'express';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { ProblemError } from '../../platform/problem';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { AttachmentsService, type UploadedBytes } from './attachments.service';

// One file and nothing else. The parser counts bytes as they arrive. At the limit it stops
// keeping them and throws the rest away, so a body that is too large never fills the memory.
const OneFile = FileInterceptor(ATTACHMENT_FILE_FIELD, {
  limits: { fileSize: ATTACHMENT_MAX_BYTES, files: 1, fields: 0 },
  // Browsers send file names as UTF-8. The parser would otherwise read them as Latin-1.
  defParamCharset: 'utf8',
});

/** Reads the upload into memory, and names what was wrong with it in our own error codes. */
@Injectable()
class AttachmentUpload extends OneFile {
  override async intercept(context: ExecutionContext, next: CallHandler) {
    try {
      return await super.intercept(context, next);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) throw new ProblemError(413, 'file-too-large');
      if (error instanceof BadRequestException) throw new ProblemError(400, 'invalid-upload');
      throw error;
    }
  }
}

@Controller()
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @RequirePermission('attachment:read')
  @Get('patients/:id/attachments')
  list(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodQuery(attachmentListQuery) query: PageQuery,
  ) {
    return this.attachments.list(ctx, id, query);
  }

  @RequirePermission('attachment:create')
  @Post('patients/:id/attachments')
  @UseInterceptors(AttachmentUpload)
  upload(@Ctx() ctx: TenantContext, @IdParam() id: string, @UploadedFile() file?: UploadedBytes) {
    return this.attachments.upload(ctx, id, file);
  }

  @RequirePermission('attachment:read')
  @Get('attachments/:id/content')
  async content(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { fileName, contentType, sizeBytes, stream } = await this.attachments.content(ctx, id);
    // Always a download, of the type we found in the content, and never something a browser
    // may look into and run. `attachment` guesses a type from the name, so the type is set last.
    response.attachment(fileName);
    response.set({
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(stream, { length: sizeBytes });
  }

  @RequirePermission('attachment:void')
  @Post('attachments/:id/void')
  @HttpCode(200)
  void(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(voidAttachmentRequest) body: VoidAttachmentRequest,
  ) {
    return this.attachments.void(ctx, id, body);
  }
}
