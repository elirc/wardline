import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  bookAppointment,
  cancelAppointment,
  patientAppointmentsQuery,
  rescheduleAppointment,
  scheduleQuery,
  type Appointment,
  type BookAppointment,
  type CancelAppointment,
  type PageQuery,
  type PatientAppointments,
  type RescheduleAppointment,
  type Schedule,
  type ScheduleQuery,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdempotencyKey, IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { AppointmentsService } from './appointments.service';

@Controller('appointments')
export class AppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @RequirePermission('appointment:read')
  @Get()
  schedule(
    @Ctx() ctx: TenantContext,
    @ZodQuery(scheduleQuery) query: ScheduleQuery,
  ): Promise<Schedule> {
    return this.appointments.schedule(ctx, query);
  }

  @RequirePermission('appointment:read')
  @Get(':id')
  read(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<Appointment> {
    return this.appointments.read(ctx, id);
  }

  @RequirePermission('appointment:book')
  @Post()
  book(
    @Ctx() ctx: TenantContext,
    @ZodBody(bookAppointment) body: BookAppointment,
    @IdempotencyKey() key: string | undefined,
  ): Promise<Appointment> {
    return this.appointments.book(ctx, body, key);
  }

  @RequirePermission('appointment:reschedule')
  @Post(':id/reschedule')
  reschedule(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(rescheduleAppointment) body: RescheduleAppointment,
  ): Promise<Appointment> {
    return this.appointments.reschedule(ctx, id, body);
  }

  @RequirePermission('appointment:cancel')
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(cancelAppointment) body: CancelAppointment,
  ): Promise<Appointment> {
    return this.appointments.cancel(ctx, id, body);
  }

  // The matrix has no permission for confirming. Whoever may book may also say that the
  // patient is coming, the patient included.
  @RequirePermission('appointment:book')
  @Post(':id/confirm')
  @HttpCode(200)
  confirm(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<Appointment> {
    return this.appointments.confirm(ctx, id);
  }

  @RequirePermission('appointment:check-in')
  @Post(':id/check-in')
  @HttpCode(200)
  checkIn(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<Appointment> {
    return this.appointments.checkIn(ctx, id);
  }

  // Recording who came and who did not is the work of the people who check patients in.
  @RequirePermission('appointment:check-in')
  @Post(':id/no-show')
  @HttpCode(200)
  noShow(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<Appointment> {
    return this.appointments.noShow(ctx, id);
  }
}

/** Under the patient's path, and still Scheduling's: the rows are appointments. */
@Controller('patients/:id/appointments')
export class PatientAppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @RequirePermission('appointment:read')
  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodQuery(patientAppointmentsQuery) query: PageQuery,
  ): Promise<PatientAppointments> {
    return this.appointments.forPatient(ctx, id, query);
  }
}
