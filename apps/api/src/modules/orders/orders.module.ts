import { Module } from '@nestjs/common';
import { PatientsModule } from '../patients';
import { VisitsModule } from '../visits';
import {
  OrdersController,
  PatientOrdersController,
  VisitOrdersController,
} from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [PatientsModule, VisitsModule],
  controllers: [VisitOrdersController, OrdersController, PatientOrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
