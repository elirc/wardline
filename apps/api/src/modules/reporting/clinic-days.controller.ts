import { Controller, Get } from '@nestjs/common';
import { clinicDaysQuery, type ClinicDaysQuery, type ClinicDaysReport } from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { ZodQuery } from '../../platform/validation';
import { ClinicDaysService } from './clinic-days.service';

@Controller('reports')
export class ClinicDaysController {
  constructor(private readonly clinicDays: ClinicDaysService) {}

  @RequirePermission('report.operations:read')
  @Get('clinic-days')
  read(
    @Ctx() ctx: TenantContext,
    @ZodQuery(clinicDaysQuery) query: ClinicDaysQuery,
  ): Promise<ClinicDaysReport> {
    return this.clinicDays.read(ctx, query);
  }
}
