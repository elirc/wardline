import { Module } from '@nestjs/common';
import { PatientsModule } from '../patients';
import { SchedulingModule } from '../scheduling';
import {
  AppointmentVisitController,
  PatientVisitsController,
  VisitsController,
} from './visits.controller';
import { VisitsService } from './visits.service';

@Module({
  imports: [PatientsModule, SchedulingModule],
  controllers: [VisitsController, PatientVisitsController, AppointmentVisitController],
  providers: [VisitsService],
  exports: [VisitsService],
})
export class VisitsModule {}
