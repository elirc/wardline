import { Module } from '@nestjs/common';
import { ClinicsModule } from './modules/clinics';
import { IdentityModule } from './modules/identity';
import { NotificationsModule } from './modules/notifications';
import { PatientsModule } from './modules/patients';
import { PortalModule } from './modules/portal';
import { PrivacyModule } from './modules/privacy';
import { SchedulingModule } from './modules/scheduling';

/** Every domain module. The API and the worker both load it. */
@Module({
  imports: [
    ClinicsModule,
    IdentityModule,
    NotificationsModule,
    PatientsModule,
    PortalModule,
    PrivacyModule,
    SchedulingModule,
  ],
})
export class DomainModule {}
