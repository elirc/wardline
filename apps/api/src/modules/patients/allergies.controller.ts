import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  allergyListQuery,
  recordAllergyRequest,
  voidAllergyRequest,
  type PageQuery,
  type RecordAllergyRequest,
  type VoidAllergyRequest,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { AllergiesService } from './allergies.service';

@Controller()
export class AllergiesController {
  constructor(private readonly allergies: AllergiesService) {}

  @RequirePermission('patient.allergies:read')
  @Get('patients/:id/allergies')
  list(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodQuery(allergyListQuery) query: PageQuery,
  ) {
    return this.allergies.list(ctx, id, query);
  }

  @RequirePermission('patient.allergies:update')
  @Post('patients/:id/allergies')
  record(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(recordAllergyRequest) body: RecordAllergyRequest,
  ) {
    return this.allergies.record(ctx, id, body);
  }

  @RequirePermission('patient.allergies:update')
  @Post('allergies/:id/void')
  @HttpCode(200)
  void(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(voidAllergyRequest) body: VoidAllergyRequest,
  ) {
    return this.allergies.void(ctx, id, body);
  }
}
