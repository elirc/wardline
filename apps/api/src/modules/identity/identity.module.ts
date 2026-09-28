import { Global, Module } from '@nestjs/common';
import { Authenticator } from '../../platform/access';
import { IdentityService } from './identity.service';
import { SessionAuthenticator, SessionService } from './sessions';

/** Global because the platform's access guard asks it who is calling, on every route. */
@Global()
@Module({
  providers: [
    IdentityService,
    SessionService,
    { provide: Authenticator, useClass: SessionAuthenticator },
  ],
  exports: [IdentityService, Authenticator],
})
export class IdentityModule {}
