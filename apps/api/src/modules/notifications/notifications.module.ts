import { Module } from '@nestjs/common';
import { ClinicsModule } from '../clinics';
import { PatientsModule } from '../patients';
import { PrivacyModule } from '../privacy';
import { SchedulingModule } from '../scheduling';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { ReminderPlanner } from './reminder-planner';
import { ReminderSender } from './reminder-sender';

@Module({
  imports: [ClinicsModule, PatientsModule, PrivacyModule, SchedulingModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, ReminderPlanner, ReminderSender],
  exports: [NotificationsService, ReminderSender],
})
export class NotificationsModule {}
