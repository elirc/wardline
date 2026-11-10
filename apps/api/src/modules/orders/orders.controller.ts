import { Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  cancelOrder,
  draftOrder,
  patientOrdersQuery,
  rewriteOrder,
  signOrder,
  type CancelOrder,
  type DraftOrder,
  type Order,
  type PageQuery,
  type PatientOrders,
  type RewriteOrder,
  type SignOrder,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { ProblemError } from '../../platform/problem';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { OrdersService } from './orders.service';
import type { OrderRefusal, Result } from './result';

/** The status of each reason. With it the reason is the `code` of the usual problem answer. */
const STATUS: Readonly<Record<OrderRefusal, number>> = {
  'invalid-cursor': 400,
  forbidden: 403,
  'patient-not-found': 404,
  'visit-not-found': 404,
  'order-not-found': 404,
  'outdated-version': 409,
  'invalid-transition': 409,
  'visit-not-open': 422,
};

/** The value of a service's answer, or its reason as the problem that the API answers with. */
async function answer<T>(result: Promise<Result<T>>): Promise<T> {
  const outcome = await result;
  if (outcome.ok) return outcome.value;
  throw new ProblemError(STATUS[outcome.reason], outcome.reason);
}

/** Under the visit's path, and still Orders': the rows are orders. */
@Controller('visits/:id/orders')
export class VisitOrdersController {
  constructor(private readonly orders: OrdersService) {}

  @RequirePermission('order:draft')
  @Post()
  draft(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(draftOrder) body: DraftOrder,
  ): Promise<Order> {
    return answer(this.orders.draft(ctx, id, body));
  }
}

@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @RequirePermission('order:read')
  @Get(':id')
  read(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<Order> {
    return answer(this.orders.read(ctx, id));
  }

  @RequirePermission('order:draft')
  @Patch(':id')
  rewrite(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(rewriteOrder) body: RewriteOrder,
  ): Promise<Order> {
    return answer(this.orders.rewrite(ctx, id, body));
  }

  @RequirePermission('order:sign')
  @Post(':id/sign')
  @HttpCode(200)
  sign(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(signOrder) body: SignOrder,
  ): Promise<Order> {
    return answer(this.orders.sign(ctx, id, body));
  }

  @RequirePermission('order:cancel')
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(cancelOrder) body: CancelOrder,
  ): Promise<Order> {
    return answer(this.orders.cancel(ctx, id, body));
  }
}

@Controller('patients/:id/orders')
export class PatientOrdersController {
  constructor(private readonly orders: OrdersService) {}

  @RequirePermission('order:read')
  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodQuery(patientOrdersQuery) query: PageQuery,
  ): Promise<PatientOrders> {
    return answer(this.orders.forPatient(ctx, id, query));
  }
}
