import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  createAppointmentType,
  updateAppointmentType,
  type AppointmentType,
  type AppointmentTypeList,
  type CreateAppointmentType,
  type UpdateAppointmentType,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody } from '../../platform/validation';
import { AppointmentTypesService } from './appointment-types.service';

@Controller('appointment-types')
export class AppointmentTypesController {
  constructor(private readonly types: AppointmentTypesService) {}

  // Whoever may see hours may see what can be booked in them.
  @RequirePermission('availability:read')
  @Get()
  async list(@Ctx() ctx: TenantContext): Promise<AppointmentTypeList> {
    return { items: await this.types.list(ctx) };
  }

  @RequirePermission('appointment-type:manage')
  @Post()
  create(
    @Ctx() ctx: TenantContext,
    @ZodBody(createAppointmentType) body: CreateAppointmentType,
  ): Promise<AppointmentType> {
    return this.types.create(ctx, body);
  }

  @RequirePermission('appointment-type:manage')
  @Patch(':id')
  update(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(updateAppointmentType) body: UpdateAppointmentType,
  ): Promise<AppointmentType> {
    return this.types.update(ctx, id, body);
  }

  @RequirePermission('appointment-type:manage')
  @Delete(':id')
  @HttpCode(204)
  remove(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<void> {
    return this.types.remove(ctx, id);
  }
}
