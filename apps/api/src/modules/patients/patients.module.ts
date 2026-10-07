import { Module } from '@nestjs/common';
import { PrivacyModule } from '../privacy';
import { PatientAccess } from './patient-access';
import { PatientConsentsController } from './patient-consents.controller';
import { PatientsController, PayersController } from './patients.controller';
import { PatientsService } from './patients.service';
import { RecordChanges } from './record-changes';

@Module({
  imports: [PrivacyModule],
  controllers: [PatientConsentsController, PatientsController, PayersController],
  providers: [PatientAccess, PatientsService, RecordChanges],
  exports: [PatientAccess, PatientsService],
})
export class PatientsModule {}
