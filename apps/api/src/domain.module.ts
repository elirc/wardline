import { Module } from '@nestjs/common';
import { ClinicsModule } from './modules/clinics';
import { IdentityModule } from './modules/identity';
import { PatientsModule } from './modules/patients';
import { SchedulingModule } from './modules/scheduling';

/** Every domain module. The API and the worker both load it. */
@Module({ imports: [ClinicsModule, IdentityModule, PatientsModule, SchedulingModule] })
export class DomainModule {}
