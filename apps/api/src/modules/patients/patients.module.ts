import { Module } from '@nestjs/common';
import { ClinicsModule } from '../clinics';
import { PrivacyModule } from '../privacy';
import { PatientAccess } from './patient-access';
import { PatientConsentsController } from './patient-consents.controller';
import { PatientReach } from './patient-reach';
import { PatientsController, PayersController } from './patients.controller';
import { PatientsService } from './patients.service';
import { RecordChanges } from './record-changes';

@Module({
  imports: [ClinicsModule, PrivacyModule],
  controllers: [PatientConsentsController, PatientsController, PayersController],
  providers: [PatientAccess, PatientReach, PatientsService, RecordChanges],
  exports: [PatientAccess, PatientReach, PatientsService],
})
export class PatientsModule {}
