import { Controller, Get } from '@nestjs/common';
import { slotsQuery, type SlotList, type SlotsQuery } from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { ZodQuery } from '../../platform/validation';
import { SlotsService } from './slots.service';

@Controller('slots')
export class SlotsController {
  constructor(private readonly slots: SlotsService) {}

  @RequirePermission('availability:read')
  @Get()
  search(@Ctx() ctx: TenantContext, @ZodQuery(slotsQuery) query: SlotsQuery): Promise<SlotList> {
    return this.slots.search(ctx, query);
  }
}
