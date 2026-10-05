import { Module } from '@nestjs/common';
import { ClinicsController } from './clinics.controller';
import { ClinicsService } from './clinics.service';
import { StaffController } from './staff.controller';
import { StaffService } from './staff.service';

@Module({
  controllers: [ClinicsController, StaffController],
  providers: [ClinicsService, StaffService],
  exports: [ClinicsService, StaffService],
})
export class ClinicsModule {}
