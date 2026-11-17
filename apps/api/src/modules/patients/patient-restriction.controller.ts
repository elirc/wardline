import { Controller, Delete, Get, Put } from '@nestjs/common';
import {
  setPatientRestrictionRequest,
  type SetPatientRestrictionRequest,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody } from '../../platform/validation';
import { PatientRestrictionService } from './patient-restriction.service';

@Controller('patients/:id')
export class PatientRestrictionController {
  constructor(private readonly restriction: PatientRestrictionService) {}

  @RequirePermission('patient:restrict')
  @Get('restriction')
  read(@Ctx() ctx: TenantContext, @IdParam() id: string) {
    return this.restriction.read(ctx, id);
  }

  @RequirePermission('patient:restrict')
  @Put('restriction')
  setFlag(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(setPatientRestrictionRequest) body: SetPatientRestrictionRequest,
  ) {
    return this.restriction.setFlag(ctx, id, body);
  }

  @RequirePermission('patient:restrict')
  @Put('care-team/:staffMemberId')
  addMember(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @IdParam('staffMemberId') staffMemberId: string,
  ) {
    return this.restriction.addMember(ctx, id, staffMemberId);
  }

  @RequirePermission('patient:restrict')
  @Delete('care-team/:staffMemberId')
  removeMember(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @IdParam('staffMemberId') staffMemberId: string,
  ) {
    return this.restriction.removeMember(ctx, id, staffMemberId);
  }
}
