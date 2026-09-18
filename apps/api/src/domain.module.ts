import { Module } from '@nestjs/common';

/** Every domain module. The API and the worker both load it. */
@Module({ imports: [] })
export class DomainModule {}
