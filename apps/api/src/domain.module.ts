import { Module } from '@nestjs/common';
import { ClinicsModule } from './modules/clinics';
import { IdentityModule } from './modules/identity';
import { OrdersModule } from './modules/orders';
import { PatientsModule } from './modules/patients';
import { PrivacyModule } from './modules/privacy';
import { SchedulingModule } from './modules/scheduling';
import { VisitsModule } from './modules/visits';

/** Every domain module. The API and the worker both load it. */
@Module({
  imports: [
    ClinicsModule,
    IdentityModule,
    OrdersModule,
    PatientsModule,
    PrivacyModule,
    SchedulingModule,
    VisitsModule,
  ],
})
export class DomainModule {}
