import { Module } from '@nestjs/common';
import { VisitBilling } from './visit-billing';

@Module({ providers: [VisitBilling] })
export class BillingModule {}
