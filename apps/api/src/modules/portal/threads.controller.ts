import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  clinicThreadsQuery,
  pageQuery,
  sendMessageRequest,
  startThreadRequest,
  type ClinicThreadsQuery,
  type Message,
  type PageQuery,
  type SendMessageRequest,
  type StartThreadRequest,
  type Thread,
  type ThreadList,
  type ThreadWithMessages,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { ThreadsService } from './threads.service';

/**
 * The patient's side. Every route works on the patient who is signed in, and none takes a
 * patient ID. The ID of a thread is checked against that patient.
 */
@Controller('portal/threads')
export class PortalThreadsController {
  constructor(private readonly threads: ThreadsService) {}

  @RequirePermission('message:read')
  @Get()
  list(@Ctx() ctx: TenantContext, @ZodQuery(pageQuery) query: PageQuery): Promise<ThreadList> {
    return this.threads.mine(ctx, query);
  }

  @RequirePermission('message:send')
  @Post()
  start(
    @Ctx() ctx: TenantContext,
    @ZodBody(startThreadRequest) body: StartThreadRequest,
  ): Promise<ThreadWithMessages> {
    return this.threads.start(ctx, body);
  }

  @RequirePermission('message:read')
  @Get(':id')
  read(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<ThreadWithMessages> {
    return this.threads.read(ctx, 'patient', id);
  }

  @RequirePermission('message:send')
  @Post(':id/messages')
  send(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(sendMessageRequest) body: SendMessageRequest,
  ): Promise<Message> {
    return this.threads.send(ctx, 'patient', id, body);
  }
}

/** The care team's side: the physicians and nurses of the clinic a thread belongs to. */
@Controller('threads')
export class ThreadsController {
  constructor(private readonly threads: ThreadsService) {}

  @RequirePermission('message:read')
  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @ZodQuery(clinicThreadsQuery) query: ClinicThreadsQuery,
  ): Promise<ThreadList> {
    return this.threads.atClinic(ctx, query);
  }

  @RequirePermission('message:read')
  @Get(':id')
  read(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<ThreadWithMessages> {
    return this.threads.read(ctx, 'care_team', id);
  }

  @RequirePermission('message:send')
  @Post(':id/messages')
  send(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(sendMessageRequest) body: SendMessageRequest,
  ): Promise<Message> {
    return this.threads.send(ctx, 'care_team', id, body);
  }

  @RequirePermission('message:send')
  @Post(':id/close')
  @HttpCode(200)
  close(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<Thread> {
    return this.threads.close(ctx, id);
  }
}
