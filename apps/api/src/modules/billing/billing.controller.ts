import { Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  claimsQuery,
  submitClaim,
  updateCharge,
  voidCharge,
  type Charge,
  type Claim,
  type Claims,
  type ClaimsQuery,
  type SubmitClaim,
  type UpdateCharge,
  type VoidCharge,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { ChargesService } from './charges.service';
import { ClaimsService } from './claims.service';

@Controller('claims')
export class ClaimsController {
  constructor(private readonly claims: ClaimsService) {}

  @RequirePermission('claim:read')
  @Get()
  list(@Ctx() ctx: TenantContext, @ZodQuery(claimsQuery) query: ClaimsQuery): Promise<Claims> {
    return this.claims.list(ctx, query);
  }

  @RequirePermission('claim:read')
  @Get(':id')
  read(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<Claim> {
    return this.claims.read(ctx, id);
  }

  @RequirePermission('claim:submit')
  @Post(':id/submit')
  @HttpCode(200)
  submit(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(submitClaim) body: SubmitClaim,
  ): Promise<Claim> {
    return this.claims.submit(ctx, id, body);
  }

  // The matrix has no permission for correcting. The correction is a claim on its way to
  // being submitted, so whoever may submit may make it.
  @RequirePermission('claim:submit')
  @Post(':id/correct')
  correct(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<Claim> {
    return this.claims.correct(ctx, id);
  }
}

@Controller('charges')
export class ChargesController {
  constructor(private readonly charges: ChargesService) {}

  @RequirePermission('charge:update')
  @Patch(':id')
  update(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(updateCharge) body: UpdateCharge,
  ): Promise<Charge> {
    return this.charges.update(ctx, id, body);
  }

  // Voiding is a change to a charge, and needs the same permission.
  @RequirePermission('charge:update')
  @Post(':id/void')
  @HttpCode(200)
  voidCharge(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(voidCharge) body: VoidCharge,
  ): Promise<Charge> {
    return this.charges.voidCharge(ctx, id, body);
  }
}
