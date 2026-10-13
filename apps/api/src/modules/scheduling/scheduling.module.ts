import { Module } from '@nestjs/common';
import { AppointmentTypesController } from './appointment-types.controller';
import { AppointmentTypesService } from './appointment-types.service';
import { AvailabilityService } from './availability.service';
import { ProvidersController } from './providers.controller';

@Module({
  controllers: [ProvidersController, AppointmentTypesController],
  providers: [AvailabilityService, AppointmentTypesService],
  exports: [AvailabilityService, AppointmentTypesService],
})
export class SchedulingModule {}
