import { Injectable } from '@nestjs/common';
import type { Db } from '@wardline/db';
import type { TenantContext } from '../../platform/context';
import { SessionService } from './sessions';

/** What other modules may ask of identity. */
@Injectable()
export class IdentityService {
  constructor(private readonly sessions: SessionService) {}

  /**
   * Signs an account out everywhere, for example when the person leaves or loses a role that
   * should not wait for the idle limit. Pass the transaction that makes that change: the
   * sessions end if and only if it commits, and the next request with one of them gets a 401.
   * Returns how many sessions were open.
   */
  endSessions(_ctx: TenantContext, tx: Db, accountId: string): Promise<number> {
    return this.sessions.endAll(tx, accountId);
  }
}
