import { Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import {
  joinWaitlist,
  waitlistQuery,
  type Appointment,
  type JoinWaitlist,
  type Waitlist,
  type WaitlistEntry,
  type WaitlistOffer,
  type WaitlistQuery,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { WaitlistService } from './waitlist.service';

@Controller('waitlist')
export class WaitlistController {
  constructor(private readonly waitlist: WaitlistService) {}

  @RequirePermission('waitlist:manage')
  @Post()
  join(
    @Ctx() ctx: TenantContext,
    @ZodBody(joinWaitlist) body: JoinWaitlist,
  ): Promise<WaitlistEntry> {
    return this.waitlist.join(ctx, body);
  }

  @RequirePermission('waitlist:manage')
  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @ZodQuery(waitlistQuery) query: WaitlistQuery,
  ): Promise<Waitlist> {
    return this.waitlist.list(ctx, query);
  }

  @RequirePermission('waitlist:manage')
  @Delete(':id')
  @HttpCode(204)
  remove(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<void> {
    return this.waitlist.remove(ctx, id);
  }
}

// The matrix has one permission for the waiting list. Whoever may put a patient on it may
// also answer for them, the patient included.
@Controller('waitlist-offers')
export class WaitlistOffersController {
  constructor(private readonly waitlist: WaitlistService) {}

  @RequirePermission('waitlist:manage')
  @Post(':id/accept')
  accept(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<Appointment> {
    return this.waitlist.accept(ctx, id);
  }

  @RequirePermission('waitlist:manage')
  @Post(':id/decline')
  @HttpCode(200)
  decline(@Ctx() ctx: TenantContext, @IdParam() id: string): Promise<WaitlistOffer> {
    return this.waitlist.decline(ctx, id);
  }
}
