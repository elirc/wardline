import { isIPv6 } from 'node:net';
import { Inject, Injectable, Logger, SetMetadata } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { TenantContext } from './context';
import { ENV, type Env } from './env';
import { ProblemError } from './problem';
import { RedisClient } from './redis';

// One round trip, and the counter can never be left without an expiry.
const COUNT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('TTL', KEYS[1])}`;

export interface Limit {
  /** Names the counter, such as "sign-in". */
  name: string;
  max: number;
  windowSeconds: number;
  /**
   * What to do when Redis cannot be asked. By default the request goes ahead uncounted. With
   * `count-here` it is counted in this process instead, which is a weaker limit, since every
   * process counts by itself, and still a limit.
   */
  withoutRedis?: 'count-here';
}

/** Where a caller stands after one counted request. */
export interface Usage {
  limit: Limit;
  used: number;
  /** Seconds until the count starts again. */
  resetSeconds: number;
}

const MINUTE = 60;

/**
 * Every route is counted under one of these, by who is calling (ADR 7). A service client gets
 * more than a person, because one key often stands for a whole system. Callers nobody has
 * recognised yet are counted by address.
 */
export const API_LIMITS = {
  person: { name: 'api.person', max: 300, windowSeconds: MINUTE },
  client: { name: 'api.client', max: 600, windowSeconds: MINUTE },
  anonymous: { name: 'api.anonymous', max: 300, windowSeconds: MINUTE },
} as const satisfies Record<string, Limit>;

/**
 * For the patient search route, on top of the caller's ordinary limit. Paging through search
 * results is a way to list a clinic group's patients, so this one also holds without Redis.
 */
export const PATIENT_SEARCH_LIMIT: Limit = {
  name: 'patient-search',
  max: 30,
  windowSeconds: MINUTE,
  withoutRedis: 'count-here',
};

export const ROUTE_LIMIT = 'wardline:route-limit';
export type RouteLimit = Limit | 'none';

/** A lower limit for this route, counted per caller on top of the ordinary one. */
export const Limited = (limit: Limit) => SetMetadata(ROUTE_LIMIT, limit);
/** Not counted at all. Only for routes that machines poll, such as health checks. */
export const Unlimited = () => SetMetadata(ROUTE_LIMIT, 'none' satisfies RouteLimit);

/** The `RateLimit-*` headers of the IETF draft, in seconds. */
function headersOf({ limit, used, resetSeconds }: Usage): Record<string, string> {
  return {
    'RateLimit-Limit': String(limit.max),
    'RateLimit-Remaining': String(Math.max(0, limit.max - used)),
    'RateLimit-Reset': String(resetSeconds),
  };
}

const exceeded = ({ limit, used }: Usage) => used > limit.max;

const tooManyRequests = (usage: Usage) =>
  new ProblemError(429, 'too-many-requests', undefined, undefined, undefined, {
    ...headersOf(usage),
    'Retry-After': String(usage.resetSeconds),
  });

/** How often a failing Redis is mentioned in the log. It would otherwise be once per request. */
const WARN_EVERY_MS = 10_000;
/** Beyond this many counters in memory, the finished ones are dropped. */
const LOCAL_SWEEP_AT = 10_000;

/** Counts requests in Redis (ADR 7). */
@Injectable()
export class RateLimiter {
  private readonly logger = new Logger(RateLimiter.name);
  private readonly local = new Map<string, { used: number; endsAt: number }>();
  private warnedAt = 0;
  private skipped = 0;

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
    const usage = await this.take(limit, key);
    if (!usage) return false;
    if (exceeded(usage)) throw tooManyRequests(usage);
    return true;
  }

  /** Counts one request and says where the caller stands. Null when it could not be counted. */
  async take(limit: Limit, key: string): Promise<Usage | null> {
    const counter = `${this.env.QUEUE_PREFIX}:rate:${limit.name}:${key}`;
    try {
      const answer = await this.redis.client.eval(COUNT, 1, counter, limit.windowSeconds);
      const [used, ttl] = answer as [number, number];
      // A counter always has an expiry. If Redis ever says otherwise, promise the whole window.
      return { limit, used, resetSeconds: ttl > 0 ? ttl : limit.windowSeconds };
    } catch (error) {
      this.warn(error, limit);
      return limit.withoutRedis === 'count-here' ? this.takeHere(limit, counter) : null;
    }
  }

  private takeHere(limit: Limit, counter: string, now = Date.now()): Usage {
    if (this.local.size >= LOCAL_SWEEP_AT) {
      for (const [name, { endsAt }] of this.local) if (endsAt <= now) this.local.delete(name);
    }
    let entry = this.local.get(counter);
    if (!entry || entry.endsAt <= now) {
      entry = { used: 0, endsAt: now + limit.windowSeconds * 1000 };
      this.local.set(counter, entry);
    }
    entry.used += 1;
    return { limit, used: entry.used, resetSeconds: Math.ceil((entry.endsAt - now) / 1000) };
  }

  private warn(error: unknown, limit: Limit) {
    this.skipped += 1;
    const now = Date.now();
    if (now - this.warnedAt < WARN_EVERY_MS) return;
    this.logger.warn({
      err: error,
      msg: 'rate limit skipped',
      limit: limit.name,
      requests: this.skipped,
    });
    this.warnedAt = now;
    this.skipped = 0;
  }
}

/** Applies the limits of a route to one request, and tells the caller where they stand. */
@Injectable()
export class RouteLimits {
  constructor(private readonly limiter: RateLimiter) {}

  /**
   * Counts the request under the caller's ordinary limit and under the route's own, if it has
   * one. Refuses with a 429 and `Retry-After` when either is passed. Otherwise the response
   * carries the `RateLimit-*` headers of whichever limit is closest to being reached.
   */
  async count(
    request: Request,
    response: Response,
    caller: TenantContext | null,
    own?: Limit,
  ): Promise<void> {
    const [ordinary, key] = counterOf(caller, request.ip);
    let closest: Usage | undefined;
    for (const limit of own ? [ordinary, own] : [ordinary]) {
      const usage = await this.limiter.take(limit, key);
      if (!usage) continue;
      if (exceeded(usage)) throw tooManyRequests(usage);
      if (!closest || unused(usage) < unused(closest)) closest = usage;
    }
    if (closest) response.set(headersOf(closest));
  }
}

const unused = ({ limit, used }: Usage) => limit.max - used;

/** The ordinary limit of a caller, and the key they are counted under. */
function counterOf(caller: TenantContext | null, address: string | undefined): [Limit, string] {
  const actor = caller?.actor;
  // A client is counted as one, whichever of its keys it uses.
  if (actor?.kind === 'service') return [API_LIMITS.client, actor.clientId];
  if (actor && 'accountId' in actor) return [API_LIMITS.person, actor.accountId];
  return [API_LIMITS.anonymous, callerOf(address)];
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
