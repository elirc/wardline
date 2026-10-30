import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  markNotificationsRead,
  notificationListQuery,
  type MarkNotificationsRead,
  type NotificationList,
  type NotificationListQuery,
  type NotificationsRead,
} from '@wardline/contracts';
import { Ctx, SignedIn } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { ZodBody, ZodQuery } from '../../platform/validation';
import { NotificationsService } from './notifications.service';

// Signed in is enough: each person sees and changes only what they themselves were told.
@SignedIn()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @ZodQuery(notificationListQuery) query: NotificationListQuery,
  ): Promise<NotificationList> {
    return this.notifications.list(ctx, query);
  }

  @Post('read')
  @HttpCode(200)
  markRead(
    @Ctx() ctx: TenantContext,
    @ZodBody(markNotificationsRead) body: MarkNotificationsRead,
  ): Promise<NotificationsRead> {
    return this.notifications.markRead(ctx, body);
  }
}
