import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { ENV, type Env } from './env';

/** Redis for counters and short-lived values. Queues have their own connections. */
@Injectable()
export class RedisClient implements OnApplicationShutdown {
  readonly client: Redis;
  private readonly logger = new Logger(RedisClient.name);

  constructor(@Inject(ENV) env: Env) {
    // Requests should fail fast when Redis is away, not wait for it to come back.
    this.client = new Redis(env.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
    this.client.on('error', (error) => this.logger.warn({ err: error, msg: 'redis' }));
  }

  onApplicationShutdown() {
    this.client.disconnect();
  }
}
