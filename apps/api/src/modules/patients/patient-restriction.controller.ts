import { Controller, Put } from '@nestjs/common';
import {
  setPatientRestrictionRequest,
  type SetPatientRestrictionRequest,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody } from '../../platform/validation';
import { PatientRestrictionService } from './patient-restriction.service';

@Controller('patients/:id/restriction')
export class PatientRestrictionController {
  constructor(private readonly restriction: PatientRestrictionService) {}

  @RequirePermission('patient:restrict')
  @Put()
  set(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(setPatientRestrictionRequest) body: SetPatientRestrictionRequest,
  ) {
    return this.restriction.set(ctx, id, body);
  }
}
