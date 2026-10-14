import { Module } from '@nestjs/common';
import { PrivacyModule } from '../privacy';
import { PatientAccess } from './patient-access';
import { PatientConsentsController } from './patient-consents.controller';
import { PatientsController } from './patients.controller';
import { PatientsService } from './patients.service';

@Module({
  imports: [PrivacyModule],
  controllers: [PatientConsentsController, PatientsController],
  providers: [PatientAccess, PatientsService],
  exports: [PatientAccess, PatientsService],
})
export class PatientsModule {}
