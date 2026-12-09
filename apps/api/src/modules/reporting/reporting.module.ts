import { Module } from '@nestjs/common';
import { ClinicsModule } from '../clinics';
import { ClinicDaysController } from './clinic-days.controller';
import { ClinicDaysJob } from './clinic-days.job';
import { ClinicDaysService } from './clinic-days.service';

@Module({
  imports: [ClinicsModule],
  controllers: [ClinicDaysController],
  providers: [ClinicDaysService, ClinicDaysJob],
  exports: [ClinicDaysService, ClinicDaysJob],
})
export class ReportingModule {}
