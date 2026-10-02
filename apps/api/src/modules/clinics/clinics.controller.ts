import { Controller, Get, Patch } from '@nestjs/common';
import {
  clinicListQuery,
  clinicUpdate,
  type Clinic,
  type ClinicListQuery,
  type ClinicUpdate,
  type Page,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { ClinicsService } from './clinics.service';

@Controller('clinics')
export class ClinicsController {
  constructor(private readonly clinics: ClinicsService) {}

  @RequirePermission('clinic:read')
  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @ZodQuery(clinicListQuery) query: ClinicListQuery,
  ): Promise<Page<Clinic>> {
    return this.clinics.list(ctx, query);
  }

  @RequirePermission('clinic:read')
  @Get(':id')
  get(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<Clinic> {
    return this.clinics.get(ctx, id);
  }

  @RequirePermission('clinic:update')
  @Patch(':id')
  update(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(clinicUpdate) body: ClinicUpdate,
  ): Promise<Clinic> {
    return this.clinics.update(ctx, id, body);
  }
}
