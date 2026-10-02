import { isIPv6 } from 'node:net';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from './env';
import { ProblemError } from './problem';
import { RedisClient } from './redis';

// One round trip, and the counter can never be left without an expiry.
const COUNT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n`;

export interface Limit {
  /** Names the counter, such as "sign-in". */
  name: string;
  max: number;
  windowSeconds: number;
}

/** Counts requests in Redis (ADR 7). */
@Injectable()
export class RateLimiter {
  private readonly logger = new Logger(RateLimiter.name);

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly redis: RedisClient,
  ) {}

  /**
   * Counts one request for `key`, which is an account, an API key or an address, and refuses
   * it with a 429 when the limit is passed. If Redis cannot be asked, the request goes ahead
   * and the failure is logged. Returns whether it was counted.
   */
  async count(limit: Limit, key: string): Promise<boolean> {
    let used: number;
    try {
      const counter = `${this.env.QUEUE_PREFIX}:rate:${limit.name}:${key}`;
      used = Number(await this.redis.client.eval(COUNT, 1, counter, limit.windowSeconds));
    } catch (error) {
      this.logger.warn({ err: error, msg: 'rate limit skipped', limit: limit.name });
      return false;
    }
    if (used > limit.max) throw new ProblemError(429, 'too-many-requests');
    return true;
  }
}

/**
 * The key to count a caller's address under. One IPv6 subscriber usually holds a whole /64,
 * so those are counted by their network and not by the single address.
 */
export function callerOf(address: string | undefined): string {
  if (!address) return 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return mapped;
  if (!isIPv6(address)) return address;
  const [head = '', tail] = address.split('%', 1)[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const missing = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  const network = groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16));
  return `${network.join(':')}::/64`;
}
