import {
  applyDecorators,
  createParamDecorator,
  Injectable,
  Optional,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { canAnywhere, type Permission } from '@wardline/permissions';
import type { Request, Response } from 'express';
import { AuditService, type AuditAction } from './audit';
import { subjectOf, type TenantContext } from './context';
import { Database } from './database';
import { forbidden, unauthenticated, type ProblemError } from './problem';
import { ROUTE_LIMIT, RouteLimits, type RouteLimit } from './rate-limit';

export type RouteAccess =
  { type: 'public' } | { type: 'signed-in' } | { type: 'permission'; permission: Permission };

export const ROUTE_ACCESS = 'wardline:route-access';
const access = (value: RouteAccess) => applyDecorators(SetMetadata(ROUTE_ACCESS, value));

/** Anyone may call this route, signed in or not. */
export const Public = () => access({ type: 'public' });
/** Any signed-in person may call this route. Only for things about themselves. */
export const SignedIn = () => access({ type: 'signed-in' });
/** The caller needs this permission somewhere. The service still checks the row. */
export const RequirePermission = (permission: Permission) =>
  access({ type: 'permission', permission });

export type AuthenticatedRequest = Request & { id?: string; tenant?: TenantContext };

/**
 * A caller we recognise and turn away, such as a service client whose key was revoked. The
 * guard answers with `problem`, and the audit log says who it was.
 */
export interface Refused {
  refused: TenantContext;
  problem: ProblemError;
}

/** Works out who is calling. The identity module provides the real one. */
export abstract class Authenticator {
  abstract authenticate(request: AuthenticatedRequest): Promise<TenantContext | Refused | null>;
}

/** Runs before every route. A route that does not say who may call it is refused. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
    private readonly db: Database,
    private readonly limits: RouteLimits,
    // Without the identity module nobody can sign in, which is all a worker needs.
    @Optional() private readonly authenticator?: Authenticator,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const declared = <T>(key: string) =>
      this.reflector.getAllAndOverride<T | undefined>(key, [
        context.getHandler(),
        context.getClass(),
      ]);
    const route = declared<RouteAccess>(ROUTE_ACCESS);
    if (!route) throw forbidden('This route does not declare who may use it');

    const http = context.switchToHttp();
    const request = http.getRequest<AuthenticatedRequest>();
    const found = route.type === 'public' ? null : await this.identify(request);
    const tenant = found && !(found instanceof Error) && !('refused' in found) ? found : null;

    // Counted whatever the outcome, so that being refused is not free. Whoever we could not
    // recognise is counted by address.
    const limit = declared<RouteLimit>(ROUTE_LIMIT);
    if (limit !== 'none') {
      await this.limits.count(request, http.getResponse<Response>(), tenant, limit);
    }
    if (route.type === 'public') return true;
    if (found instanceof Error) throw found;

    const action = route.type === 'permission' ? route.permission : 'route:use';
    if (found && 'refused' in found) {
      await this.recordRefusal(found.refused, action);
      throw found.problem;
    }
    if (!tenant) throw unauthenticated();
    request.tenant = tenant;

    const subject = subjectOf(tenant.actor);
    const allowed =
      route.type === 'permission'
        ? subject && canAnywhere(subject, route.permission)
        : // Routes for "whoever is signed in" are about a person. A key is not one.
          tenant.actor.kind !== 'service';
    if (!allowed) {
      await this.recordRefusal(tenant, action);
      throw forbidden();
    }
    return true;
  }

  /** The caller, or the error that says why they could not be recognised. */
  private async identify(
    request: AuthenticatedRequest,
  ): Promise<TenantContext | Refused | Error | null> {
    try {
      return (await this.authenticator?.authenticate(request)) ?? null;
    } catch (error) {
      if (error instanceof Error) return error;
      throw error;
    }
  }

  // The request log has the path, under the same request ID.
  private recordRefusal(tenant: TenantContext, action: AuditAction): Promise<void> {
    return this.audit.record(tenant, this.db.for(tenant), {
      action,
      resourceType: 'route',
      outcome: 'denied',
    });
  }
}

/** The caller's TenantContext, as a controller argument. */
export const Ctx = createParamDecorator((_: unknown, context: ExecutionContext): TenantContext => {
  const { tenant } = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!tenant) throw unauthenticated();
  return tenant;
});
