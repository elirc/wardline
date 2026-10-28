import { Module } from '@nestjs/common';
import { ClinicsModule } from '../clinics';
import { PatientsModule } from '../patients';
import { PrivacyModule } from '../privacy';
import { SchedulingModule } from '../scheduling';
import { ReminderPlanner } from './reminder-planner';
import { ReminderSender } from './reminder-sender';

@Module({
  imports: [ClinicsModule, PatientsModule, PrivacyModule, SchedulingModule],
  providers: [ReminderPlanner, ReminderSender],
  exports: [ReminderSender],
})
export class NotificationsModule {}
