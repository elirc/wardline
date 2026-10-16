import { Controller, Delete, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  availabilityQuery,
  createException,
  createProvider,
  providersQuery,
  replaceAvailability,
  type AvailabilityQuery,
  type CreateException,
  type CreateProvider,
  type ExceptionCreated,
  type Provider,
  type ProviderAvailability,
  type ProviderList,
  type ProvidersQuery,
  type ReplaceAvailability,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { AvailabilityService } from './availability.service';

@Controller('providers')
export class ProvidersController {
  constructor(private readonly availability: AvailabilityService) {}

  @RequirePermission('availability:read')
  @Get()
  async list(
    @Ctx() ctx: TenantContext,
    @ZodQuery(providersQuery) query: ProvidersQuery,
  ): Promise<ProviderList> {
    return { items: await this.availability.providersAt(ctx, query.clinicId) };
  }

  @RequirePermission('provider:manage')
  @Post()
  create(
    @Ctx() ctx: TenantContext,
    @ZodBody(createProvider) body: CreateProvider,
  ): Promise<Provider> {
    return this.availability.addProvider(ctx, body);
  }

  @RequirePermission('availability:read')
  @Get(':id/availability')
  read(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodQuery(availabilityQuery) query: AvailabilityQuery,
  ): Promise<ProviderAvailability> {
    return this.availability.read(ctx, id, query);
  }

  @RequirePermission('availability:update')
  @Put(':id/availability')
  replaceWeekday(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(replaceAvailability) body: ReplaceAvailability,
  ): Promise<ProviderAvailability> {
    return this.availability.replaceWeekday(ctx, id, body);
  }

  @RequirePermission('availability:update')
  @Post(':id/exceptions')
  addException(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(createException) body: CreateException,
  ): Promise<ExceptionCreated> {
    return this.availability.addException(ctx, id, body);
  }

  @RequirePermission('availability:update')
  @Delete(':id/exceptions/:exceptionId')
  @HttpCode(204)
  removeException(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @IdParam('exceptionId') exceptionId: string,
  ): Promise<void> {
    return this.availability.removeException(ctx, id, exceptionId);
  }
}
