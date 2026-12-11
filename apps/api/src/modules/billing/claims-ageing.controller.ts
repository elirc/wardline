import { Controller, Get } from '@nestjs/common';
import { claimsAgeingQuery, type ClaimsAgeing, type ClaimsAgeingQuery } from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { ZodQuery } from '../../platform/validation';
import { ClaimsAgeingService } from './claims-ageing.service';

@Controller('reports')
export class ClaimsAgeingController {
  constructor(private readonly ageing: ClaimsAgeingService) {}

  @RequirePermission('report.claims-ageing:read')
  @Get('claims-ageing')
  read(
    @Ctx() ctx: TenantContext,
    @ZodQuery(claimsAgeingQuery) query: ClaimsAgeingQuery,
  ): Promise<ClaimsAgeing> {
    return this.ageing.read(ctx, query);
  }
}
