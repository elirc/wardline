import { Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import {
  addInsurancePolicyRequest,
  patientContactKind,
  patientHistoryQuery,
  patientSearchRequest,
  payersQuery,
  putPatientContactRequests,
  registerAtClinicRequest,
  registerPatientRequest,
  updateInsurancePolicyRequest,
  updatePatientDemographicsRequest,
  updatePatientIdentityRequest,
  versionQuery,
  type AddInsurancePolicyRequest,
  type PageQuery,
  type PatientSearchRequest,
  type PutPatientContactRequest,
  type RegisterAtClinicRequest,
  type RegisterPatientRequest,
  type UpdateInsurancePolicyRequest,
  type UpdatePatientDemographicsRequest,
  type UpdatePatientIdentityRequest,
  type VersionQuery,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { ProblemError } from '../../platform/problem';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { PatientsService } from './patients.service';

@Controller('patients')
export class PatientsController {
  constructor(private readonly patients: PatientsService) {}

  // A POST, so that names and birth dates stay out of access logs.
  @RequirePermission('patient:search')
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

  // The same permission as a new patient: both put somebody on the clinic's books.
  @RequirePermission('patient:create')
  @Post(':id/clinics')
  @HttpCode(200)
  registerAt(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(registerAtClinicRequest) body: RegisterAtClinicRequest,
  ) {
    return this.patients.registerAt(ctx, id, body);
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

  // One route per kind, because each kind has its own fields to check.
  @RequirePermission('patient.contact:update')
  @Put(':id/contacts/phone')
  setPhone(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(putPatientContactRequests.phone) body: PutPatientContactRequest<'phone'>,
  ) {
    return this.patients.setContact(ctx, id, 'phone', body);
  }

  @RequirePermission('patient.contact:update')
  @Put(':id/contacts/email')
  setEmail(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(putPatientContactRequests.email) body: PutPatientContactRequest<'email'>,
  ) {
    return this.patients.setContact(ctx, id, 'email', body);
  }

  @RequirePermission('patient.contact:update')
  @Put(':id/contacts/address')
  setAddress(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(putPatientContactRequests.address) body: PutPatientContactRequest<'address'>,
  ) {
    return this.patients.setContact(ctx, id, 'address', body);
  }

  @RequirePermission('patient.contact:update')
  @Put(':id/contacts/emergency')
  setEmergencyContact(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(putPatientContactRequests.emergency) body: PutPatientContactRequest<'emergency'>,
  ) {
    return this.patients.setContact(ctx, id, 'emergency', body);
  }

  @RequirePermission('patient.contact:update')
  @Delete(':id/contacts/:kind')
  removeContact(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @Param('kind') kind: string,
    @ZodQuery(versionQuery) { version }: VersionQuery,
  ) {
    const known = patientContactKind.safeParse(kind);
    if (!known.success) throw new ProblemError(404, 'route-not-found');
    return this.patients.removeContact(ctx, id, known.data, version);
  }

  @RequirePermission('patient.insurance:update')
  @Post(':id/insurance')
  addPolicy(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(addInsurancePolicyRequest) body: AddInsurancePolicyRequest,
  ) {
    return this.patients.addPolicy(ctx, id, body);
  }

  @RequirePermission('patient.insurance:update')
  @Patch(':id/insurance/:policyId')
  updatePolicy(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @IdParam('policyId') policyId: string,
    @ZodBody(updateInsurancePolicyRequest) body: UpdateInsurancePolicyRequest,
  ) {
    return this.patients.updatePolicy(ctx, id, policyId, body);
  }

  @RequirePermission('patient.insurance:update')
  @Delete(':id/insurance/:policyId')
  removePolicy(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @IdParam('policyId') policyId: string,
    @ZodQuery(versionQuery) { version }: VersionQuery,
  ) {
    return this.patients.removePolicy(ctx, id, policyId, version);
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

@Controller('payers')
export class PayersController {
  constructor(private readonly patients: PatientsService) {}

  // Whoever may read a patient's insurance may see which payers there are.
  @RequirePermission('patient.insurance:read')
  @Get()
  list(@Ctx() ctx: TenantContext, @ZodQuery(payersQuery) query: PageQuery) {
    return this.patients.payers(ctx, query);
  }
}
