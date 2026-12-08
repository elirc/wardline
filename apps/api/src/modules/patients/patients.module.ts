import { Module } from '@nestjs/common';
import { ClinicsModule } from '../clinics';
import { PrivacyModule } from '../privacy';
import { AuditEventsController } from './audit-events.controller';
import { BreakGlassController } from './break-glass.controller';
import { PatientAccess } from './patient-access';
import { PatientConsentsController } from './patient-consents.controller';
import { PatientReach } from './patient-reach';
import { PatientRestrictionController } from './patient-restriction.controller';
import { PatientRestrictionService } from './patient-restriction.service';
import { PatientsController, PayersController } from './patients.controller';
import { PatientsService } from './patients.service';
import { RecordChanges } from './record-changes';

@Module({
  imports: [ClinicsModule, PrivacyModule],
  controllers: [
    AuditEventsController,
    BreakGlassController,
    PatientConsentsController,
    PatientRestrictionController,
    PatientsController,
    PayersController,
  ],
  providers: [
    PatientAccess,
    PatientReach,
    PatientRestrictionService,
    PatientsService,
    RecordChanges,
  ],
  exports: [PatientAccess, PatientReach, PatientsService],
})
export class PatientsModule {}
