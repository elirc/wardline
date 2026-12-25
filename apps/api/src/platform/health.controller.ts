import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';
import { Public } from './access';
import { Database } from './database';
import { ProblemError } from './problem';
import { Unlimited } from './rate-limit';
import { RedisClient } from './redis';

@Public()
@Unlimited()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    private readonly db: Database,
    private readonly redis: RedisClient,
  ) {}

  /** The process is running. */
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  /** The process can do useful work. */
  @Get('ready')
  async ready() {
    const checks = await Promise.allSettled([
      this.db.unscoped.clinicGroup.findFirst({ select: { id: true } }),
      this.redis.client.ping(),
    ]);
    if (checks.some((check) => check.status === 'rejected'))
      throw new ProblemError(503, 'not-ready');
    return { status: 'ok' };
  }
}
