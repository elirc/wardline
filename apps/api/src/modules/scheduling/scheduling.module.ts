import { Module } from '@nestjs/common';
import { ClinicsModule } from '../clinics';
import { PatientsModule } from '../patients';
import { AppointmentTypesController } from './appointment-types.controller';
import { AppointmentTypesService } from './appointment-types.service';
import { AppointmentsController, PatientAppointmentsController } from './appointments.controller';
import { AppointmentsService } from './appointments.service';
import { AvailabilityService } from './availability.service';
import { Directory } from './directory';
import { ProvidersController } from './providers.controller';
import { SlotReservations } from './slot-reservations';
import { SlotsController } from './slots.controller';
import { SlotsService } from './slots.service';
import { WaitlistOffers } from './waitlist-offers';
import { WaitlistController, WaitlistOffersController } from './waitlist.controller';
import { WaitlistService } from './waitlist.service';

@Module({
  imports: [ClinicsModule, PatientsModule],
  controllers: [
    ProvidersController,
    AppointmentTypesController,
    SlotsController,
    AppointmentsController,
    PatientAppointmentsController,
    WaitlistController,
    WaitlistOffersController,
  ],
  providers: [
    Directory,
    AvailabilityService,
    AppointmentTypesService,
    SlotsService,
    SlotReservations,
    AppointmentsService,
    WaitlistOffers,
    WaitlistService,
  ],
  exports: [
    AvailabilityService,
    AppointmentTypesService,
    SlotsService,
    SlotReservations,
    AppointmentsService,
    WaitlistService,
  ],
})
export class SchedulingModule {}
