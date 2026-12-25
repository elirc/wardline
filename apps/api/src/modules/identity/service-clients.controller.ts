import { Controller, Delete, Get, Header, HttpCode, Post } from '@nestjs/common';
import {
  pageQuery,
  serviceClientCreate,
  serviceKeyCreate,
  type IssuedServiceKey,
  type Page,
  type PageQuery,
  type ServiceClient,
  type ServiceClientCreate,
  type ServiceKeyCreate,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { ServiceClientService } from './service-clients.service';

/** For system admins, in the clinic group they are working in. */
@RequirePermission('service-client:manage')
@Controller('service-clients')
export class ServiceClientController {
  constructor(private readonly clients: ServiceClientService) {}

  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @ZodQuery(pageQuery) query: PageQuery,
  ): Promise<Page<ServiceClient>> {
    return this.clients.list(ctx, query);
  }

  @Post()
  // The answer holds the key, and nothing on the way should keep a copy.
  @Header('Cache-Control', 'no-store')
  create(
    @Ctx() ctx: TenantContext,
    @ZodBody(serviceClientCreate) body: ServiceClientCreate,
  ): Promise<IssuedServiceKey> {
    return this.clients.create(ctx, body);
  }

  @Post(':id/keys')
  @Header('Cache-Control', 'no-store')
  issueKey(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(serviceKeyCreate) body: ServiceKeyCreate,
  ): Promise<IssuedServiceKey> {
    return this.clients.issueKey(ctx, id, body);
  }

  @Delete(':id/keys/:keyId')
  @HttpCode(204)
  async revokeKey(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @IdParam('keyId') keyId: string,
  ): Promise<void> {
    await this.clients.revokeKey(ctx, id, keyId);
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<void> {
    await this.clients.revoke(ctx, id);
  }
}
