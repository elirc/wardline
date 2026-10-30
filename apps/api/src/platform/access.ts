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
import type { Request } from 'express';
import { AuditService } from './audit';
import { subjectOf, type TenantContext } from './context';
import { Database } from './database';
import { forbidden, unauthenticated } from './problem';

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

const BACKGROUND = 'wardline:background';
/**
 * A route that an open app asks by itself, on a timer, with nobody at the keyboard. It needs a
 * session like any other route, and calling it does not count as activity: a session that
 * only such calls reach still ends at its idle limit (ADR 7).
 */
export const Background = () => SetMetadata(BACKGROUND, true);

export type AuthenticatedRequest = Request & { id?: string; tenant?: TenantContext };

/** Works out who is calling. The identity module provides the real one. */
export abstract class Authenticator {
  /** `background` is true for a call that must not keep the session from going idle. */
  abstract authenticate(
    request: AuthenticatedRequest,
    background?: boolean,
  ): Promise<TenantContext | null>;
}

/** Runs before every route. A route that does not say who may call it is refused. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
    private readonly db: Database,
    // Without the identity module nobody can sign in, which is all a worker needs.
    @Optional() private readonly authenticator?: Authenticator,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const route = this.reflector.getAllAndOverride<RouteAccess | undefined>(ROUTE_ACCESS, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!route) throw forbidden('This route does not declare who may use it');
    if (route.type === 'public') return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const targets = [context.getHandler(), context.getClass()];
    const background = this.reflector.getAllAndOverride<boolean>(BACKGROUND, targets) === true;
    const tenant = await this.authenticator?.authenticate(request, background);
    if (!tenant) throw unauthenticated();
    request.tenant = tenant;

    if (route.type === 'permission') {
      const subject = subjectOf(tenant.actor);
      if (!subject || !canAnywhere(subject, route.permission)) {
        // The request log has the path, under the same request ID.
        await this.audit.record(tenant, this.db.for(tenant), {
          action: route.permission,
          resourceType: 'route',
          outcome: 'denied',
        });
        throw forbidden();
      }
    }
    return true;
  }
}

/** The caller's TenantContext, as a controller argument. */
export const Ctx = createParamDecorator((_: unknown, context: ExecutionContext): TenantContext => {
  const { tenant } = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!tenant) throw unauthenticated();
  return tenant;
});
