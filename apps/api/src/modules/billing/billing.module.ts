import { Module } from '@nestjs/common';
import { ClaimsAgeingController } from './claims-ageing.controller';
import { ClaimsAgeingService } from './claims-ageing.service';
import { VisitBilling } from './visit-billing';

@Module({
  controllers: [ClaimsAgeingController],
  providers: [VisitBilling, ClaimsAgeingService],
})
export class BillingModule {}
