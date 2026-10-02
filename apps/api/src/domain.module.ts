import { Module } from '@nestjs/common';
import { ClinicsModule } from './modules/clinics';
import { IdentityModule } from './modules/identity';
import { PatientsModule } from './modules/patients';

/** Every domain module. The API and the worker both load it. */
@Module({ imports: [IdentityModule, ClinicsModule, PatientsModule] })
export class DomainModule {}
