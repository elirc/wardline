import { Module } from '@nestjs/common';
import { IdentityModule } from './modules/identity';

/** Every domain module. The API and the worker both load it. */
@Module({ imports: [IdentityModule] })
export class DomainModule {}
