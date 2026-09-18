import { Module } from '@nestjs/common';
import { DomainModule } from './domain.module';
import { PlatformModule } from './platform/platform.module';

@Module({ imports: [PlatformModule, DomainModule] })
export class AppModule {}
