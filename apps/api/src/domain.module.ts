import { Module } from '@nestjs/common';
import { BillingModule } from './modules/billing';
import { ClinicsModule } from './modules/clinics';
import { IdentityModule } from './modules/identity';
import { PatientsModule } from './modules/patients';
import { PrivacyModule } from './modules/privacy';
import { SchedulingModule } from './modules/scheduling';
import { VisitsModule } from './modules/visits';

/** Every domain module. The API and the worker both load it. */
@Module({
  imports: [
    BillingModule,
    ClinicsModule,
    IdentityModule,
    PatientsModule,
    PrivacyModule,
    SchedulingModule,
    VisitsModule,
  ],
})
export class DomainModule {}
