import { Injectable } from '@nestjs/common';
import { SERVICE_KEY_PREFIX } from '@wardline/contracts';
import { Authenticator, type AuthenticatedRequest, type Refused } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { invalidKey, ServiceClientService } from './service-clients.service';
import { SessionAuthenticator } from './sessions';

const BEARER = new RegExp(`^Bearer (${SERVICE_KEY_PREFIX}[\\w-]+)$`);

/**
 * Works out who is calling: a service with a key, or a person with a session cookie. A
 * request that sends an `Authorization` header is judged by that alone. A refused key must
 * stay refused, whatever cookie comes with it.
 */
@Injectable()
export class CallerAuthenticator extends Authenticator {
  constructor(
    private readonly sessions: SessionAuthenticator,
    private readonly clients: ServiceClientService,
  ) {
    super();
  }

  async authenticate(request: AuthenticatedRequest): Promise<TenantContext | Refused | null> {
    const { authorization } = request.headers;
    if (authorization === undefined) return this.sessions.authenticate(request);
    const key = BEARER.exec(authorization)?.[1];
    const caller = key ? await this.clients.authenticate(key, request.id) : null;
    if (!caller) throw invalidKey();
    return caller;
  }
}
