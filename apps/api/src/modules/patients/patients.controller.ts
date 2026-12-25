import { Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  patientHistoryQuery,
  patientSearchRequest,
  registerPatientRequest,
  updatePatientDemographicsRequest,
  updatePatientIdentityRequest,
  type PageQuery,
  type PatientSearchRequest,
  type RegisterPatientRequest,
  type UpdatePatientDemographicsRequest,
  type UpdatePatientIdentityRequest,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { Limited, PATIENT_SEARCH_LIMIT } from '../../platform/rate-limit';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { PatientsService } from './patients.service';

@Controller('patients')
export class PatientsController {
  constructor(private readonly patients: PatientsService) {}

  // A POST, so that names and birth dates stay out of access logs.
  @RequirePermission('patient:search')
  // Page after page of results is a list of the group's patients.
  @Limited(PATIENT_SEARCH_LIMIT)
  @Post('search')
  @HttpCode(200)
  search(@Ctx() ctx: TenantContext, @ZodBody(patientSearchRequest) body: PatientSearchRequest) {
    return this.patients.search(ctx, body);
  }

  @RequirePermission('patient:create')
  @Post()
  register(
    @Ctx() ctx: TenantContext,
    @ZodBody(registerPatientRequest) body: RegisterPatientRequest,
  ) {
    return this.patients.register(ctx, body);
  }

  @RequirePermission('patient:read')
  @Get(':id')
  read(@Ctx() ctx: TenantContext, @IdParam() id: string) {
    return this.patients.read(ctx, id);
  }

  @RequirePermission('patient:update')
  @Patch(':id/identity')
  updateIdentity(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(updatePatientIdentityRequest) body: UpdatePatientIdentityRequest,
  ) {
    return this.patients.updateIdentity(ctx, id, body);
  }

  @RequirePermission('patient.demographics:update')
  @Patch(':id/demographics')
  updateDemographics(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(updatePatientDemographicsRequest) body: UpdatePatientDemographicsRequest,
  ) {
    return this.patients.updateDemographics(ctx, id, body);
  }

  @RequirePermission('patient.history:read')
  @Get(':id/history')
  history(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodQuery(patientHistoryQuery) query: PageQuery,
  ) {
    return this.patients.history(ctx, id, query);
  }
}
