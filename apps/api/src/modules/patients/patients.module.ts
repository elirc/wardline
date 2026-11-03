import { Module } from '@nestjs/common';
import { PrivacyModule } from '../privacy';
import { AllergiesController } from './allergies.controller';
import { AllergiesService } from './allergies.service';
import { PatientAccess } from './patient-access';
import { PatientConsentsController } from './patient-consents.controller';
import { PatientReach } from './patient-reach';
import { PatientsController, PayersController } from './patients.controller';
import { PatientsService } from './patients.service';
import { RecordChanges } from './record-changes';

@Module({
  imports: [PrivacyModule],
  controllers: [
    AllergiesController,
    PatientConsentsController,
    PatientsController,
    PayersController,
  ],
  providers: [AllergiesService, PatientAccess, PatientReach, PatientsService, RecordChanges],
  exports: [PatientAccess, PatientReach, PatientsService],
})
export class PatientsModule {}
