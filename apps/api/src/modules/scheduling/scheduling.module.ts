import { Module } from '@nestjs/common';
import { AppointmentTypesController } from './appointment-types.controller';
import { AppointmentTypesService } from './appointment-types.service';
import { AvailabilityService } from './availability.service';
import { ProvidersController } from './providers.controller';
import { SlotsController } from './slots.controller';
import { SlotsService } from './slots.service';

@Module({
  controllers: [ProvidersController, AppointmentTypesController, SlotsController],
  providers: [AvailabilityService, AppointmentTypesService, SlotsService],
  exports: [AvailabilityService, AppointmentTypesService, SlotsService],
})
export class SchedulingModule {}
