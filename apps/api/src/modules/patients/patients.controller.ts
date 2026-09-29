import { Controller, Get } from '@nestjs/common';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam } from '../../platform/validation';
import { PatientsService } from './patients.service';

@Controller('patients')
export class PatientsController {
  constructor(private readonly patients: PatientsService) {}

  @RequirePermission('patient:read')
  @Get(':id')
  read(@Ctx() ctx: TenantContext, @IdParam() id: string) {
    return this.patients.read(ctx, id);
  }
}
