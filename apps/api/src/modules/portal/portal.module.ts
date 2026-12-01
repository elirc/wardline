import { Module } from '@nestjs/common';
import { PatientsModule } from '../patients';
import { PortalThreadsController, ThreadsController } from './threads.controller';
import { ThreadsService } from './threads.service';

@Module({
  imports: [PatientsModule],
  controllers: [PortalThreadsController, ThreadsController],
  providers: [ThreadsService],
  exports: [ThreadsService],
})
export class PortalModule {}
