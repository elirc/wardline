import { Module } from '@nestjs/common';
import { IdentityModule } from './modules/identity';
import { PatientsModule } from './modules/patients';

/** Every domain module. The API and the worker both load it. */
@Module({ imports: [IdentityModule, PatientsModule] })
export class DomainModule {}
