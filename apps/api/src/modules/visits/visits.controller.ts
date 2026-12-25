import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  completeVisit,
  openVisit,
  patientVisitsQuery,
  type AppointmentVisit,
  type CompleteVisit,
  type OpenVisit,
  type PageQuery,
  type PatientVisits,
  type Visit,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { VisitsService } from './visits.service';

@Controller('visits')
export class VisitsController {
  constructor(private readonly visits: VisitsService) {}

  @RequirePermission('visit:open')
  @Post()
  open(@Ctx() ctx: TenantContext, @ZodBody(openVisit) body: OpenVisit): Promise<Visit> {
    return this.visits.open(ctx, body);
  }

  @RequirePermission('visit:read')
  @Get(':id')
  read(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<Visit> {
    return this.visits.read(ctx, id);
  }

  @RequirePermission('visit:complete')
  @Post(':id/complete')
  @HttpCode(200)
  complete(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(completeVisit) body: CompleteVisit,
  ): Promise<Visit> {
    return this.visits.complete(ctx, id, body);
  }
}

/** Under the patient's path, like the patient's appointments. */
@Controller('patients/:id/visits')
export class PatientVisitsController {
  constructor(private readonly visits: VisitsService) {}

  @RequirePermission('visit:read')
  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodQuery(patientVisitsQuery) query: PageQuery,
  ): Promise<PatientVisits> {
    return this.visits.forPatient(ctx, id, query);
  }
}

/**
 * Under the appointment's path, and still Records': the row is a visit, and Scheduling may
 * not call this module. Whoever may read the appointment may ask.
 */
@Controller('appointments/:id/visit')
export class AppointmentVisitController {
  constructor(private readonly visits: VisitsService) {}

  @RequirePermission('appointment:read')
  @Get()
  read(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<AppointmentVisit> {
    return this.visits.ofAppointment(ctx, id);
  }
}
