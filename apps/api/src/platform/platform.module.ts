import { Global, Module } from '@nestjs/common';
import { APP_GUARD, DiscoveryModule } from '@nestjs/core';
import { loadEnv } from '@wardline/config';
import { LoggerModule } from 'nestjs-pino';
import { AccessGuard } from './access';
import { AuditService } from './audit';
import { Database } from './database';
import { ENV, type Env } from './env';
import { EventDelivery } from './event-delivery';
import { EventRegistry, Outbox } from './events';
import { HealthController } from './health.controller';
import { loggerOptions } from './logging';
import { MessageGateway } from './messages';
import { OriginGuard } from './origin';
import { RateLimiter } from './rate-limit';
import { RedisClient } from './redis';
import { WebhookInbox, WebhookRegistry } from './webhooks';
import { WebhookBodyCleanUp } from './webhooks.clean-up';
import { WebhooksController } from './webhooks.controller';

const environment = { provide: ENV, useFactory: () => loadEnv() };

@Global()
@Module({ providers: [environment], exports: [environment] })
class EnvironmentModule {}

@Global()
@Module({
  imports: [
    EnvironmentModule,
    DiscoveryModule,
    LoggerModule.forRootAsync({ inject: [ENV], useFactory: (env: Env) => loggerOptions(env) }),
  ],
  controllers: [HealthController, WebhooksController],
  providers: [
    AuditService,
    Database,
    EventDelivery,
    EventRegistry,
    MessageGateway,
    Outbox,
    RateLimiter,
    RedisClient,
    WebhookBodyCleanUp,
    WebhookInbox,
    WebhookRegistry,
    // Guards run in this order.
    { provide: APP_GUARD, useClass: OriginGuard },
    { provide: APP_GUARD, useClass: AccessGuard },
  ],
  exports: [
    AuditService,
    Database,
    EventDelivery,
    EventRegistry,
    MessageGateway,
    Outbox,
    RateLimiter,
    RedisClient,
    WebhookInbox,
  ],
})
export class PlatformModule {}
