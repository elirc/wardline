import { Controller, HttpCode, Param, Post, Req, type RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from './access';
import { ProblemError } from './problem';
import { WebhookInbox } from './webhooks';

@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly inbox: WebhookInbox) {}

  /** Partners have no session. The signature is what lets them in. */
  @Public()
  @Post(':partner')
  @HttpCode(202)
  async receive(
    @Param('partner') partner: string,
    @Req() request: RawBodyRequest<Request>,
  ): Promise<void> {
    // Only a parsed JSON body comes with the bytes that were signed.
    if (!request.is('application/json')) throw new ProblemError(415, 'webhook-not-json');
    await this.inbox.receive(
      partner,
      {
        timestamp: request.get('x-timestamp'),
        deliveryId: request.get('x-delivery-id'),
        signature: request.get('x-signature'),
      },
      request.rawBody ?? Buffer.alloc(0),
    );
  }
}
