import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  breakGlassListQuery,
  reviewBreakGlassRequest,
  type BreakGlassListQuery,
  type ReviewBreakGlassRequest,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { BreakGlassReviewService } from './break-glass-review.service';

/**
 * The review of grants. Opening one is in the `patients` module, because it has to check the
 * patient. These two routes ask only about grants, so they can live with them.
 */
@Controller('break-glass')
export class BreakGlassReviewController {
  constructor(private readonly reviews: BreakGlassReviewService) {}

  @RequirePermission('break-glass:review')
  @Get()
  list(@Ctx() ctx: TenantContext, @ZodQuery(breakGlassListQuery) query: BreakGlassListQuery) {
    return this.reviews.list(ctx, query);
  }

  @RequirePermission('break-glass:review')
  @Post(':id/review')
  @HttpCode(200)
  review(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(reviewBreakGlassRequest) body: ReviewBreakGlassRequest,
  ) {
    return this.reviews.review(ctx, id, body);
  }
}
