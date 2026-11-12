import { Module } from '@nestjs/common';
import { PatientsModule } from '../patients';
import { BillingAccess } from './billing-access';
import { ChargesController, ClaimsController } from './billing.controller';
import { ChargesService } from './charges.service';
import { ClaimsService } from './claims.service';
import { VisitBilling } from './visit-billing';

@Module({
  imports: [PatientsModule],
  controllers: [ClaimsController, ChargesController],
  providers: [BillingAccess, ChargesService, ClaimsService, VisitBilling],
  exports: [ChargesService, ClaimsService],
})
export class BillingModule {}
