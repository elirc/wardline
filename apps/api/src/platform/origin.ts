import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { SESSION_COOKIE } from '@wardline/contracts';
import type { Request } from 'express';
import { ENV, type Env } from './env';
import { ProblemError } from './problem';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Refuses a change that another site's page sends with our session cookie (ADR 7). Callers
 * without the cookie have nothing a foreign page could borrow: webhooks and API keys prove
 * themselves in other ways.
 */
@Injectable()
export class OriginGuard implements CanActivate {
  private readonly ours: Set<string>;

  constructor(@Inject(ENV) env: Env) {
    this.ours = new Set(
      [env.STAFF_WEB_ORIGIN, env.PORTAL_WEB_ORIGIN].map((url) => new URL(url).origin),
    );
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (READS.has(request.method) || !request.cookies?.[SESSION_COOKIE]) return true;
    if (this.ours.has(request.headers.origin ?? '')) return true;
    throw new ProblemError(403, 'origin-not-allowed');
  }
}
