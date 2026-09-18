import { Module } from '@nestjs/common';
import { DomainModule } from './domain.module';
import { PlatformModule } from './platform/platform.module';
import { WorkerRuntime } from './platform/worker-runtime';

@Module({ imports: [PlatformModule, DomainModule], providers: [WorkerRuntime] })
export class WorkerModule {}
