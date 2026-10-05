import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  staffAssignmentsUpdate,
  staffInvite,
  staffListQuery,
  type Page,
  type StaffAssignmentsUpdate,
  type StaffInvite,
  type StaffListQuery,
  type StaffMember,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { StaffService } from './staff.service';

@Controller('staff')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @RequirePermission('staff:read')
  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @ZodQuery(staffListQuery) query: StaffListQuery,
  ): Promise<Page<StaffMember>> {
    return this.staff.list(ctx, query);
  }

  @RequirePermission('staff:manage')
  @Post()
  invite(@Ctx() ctx: TenantContext, @ZodBody(staffInvite) body: StaffInvite): Promise<StaffMember> {
    return this.staff.invite(ctx, body);
  }

  @RequirePermission('staff:manage')
  @Put(':id/assignments')
  setAssignments(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(staffAssignmentsUpdate) body: StaffAssignmentsUpdate,
  ): Promise<StaffMember> {
    return this.staff.setAssignments(ctx, id, body);
  }

  @RequirePermission('staff:manage')
  @Post(':id/leave')
  @HttpCode(204)
  leave(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<void> {
    return this.staff.leave(ctx, id);
  }
}
