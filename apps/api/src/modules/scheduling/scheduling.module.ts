import { Module } from '@nestjs/common';
import { PatientsModule } from '../patients';
import { AppointmentTypesController } from './appointment-types.controller';
import { AppointmentTypesService } from './appointment-types.service';
import { AppointmentsController, PatientAppointmentsController } from './appointments.controller';
import { AppointmentsService } from './appointments.service';
import { AvailabilityService } from './availability.service';
import { ProvidersController } from './providers.controller';
import { SlotReservations } from './slot-reservations';
import { SlotsController } from './slots.controller';
import { SlotsService } from './slots.service';

@Module({
  imports: [PatientsModule],
  controllers: [
    ProvidersController,
    AppointmentTypesController,
    SlotsController,
    AppointmentsController,
    PatientAppointmentsController,
  ],
  providers: [
    AvailabilityService,
    AppointmentTypesService,
    SlotsService,
    SlotReservations,
    AppointmentsService,
  ],
  exports: [
    AvailabilityService,
    AppointmentTypesService,
    SlotsService,
    SlotReservations,
    AppointmentsService,
  ],
})
export class SchedulingModule {}
