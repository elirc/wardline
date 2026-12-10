import { Global, Module } from '@nestjs/common';
import { Authenticator } from '../../platform/access';
import { CallerAuthenticator } from './callers';
import { IdentityCleanUp } from './clean-up';
import { IdentityMessages } from './identity.messages';
import { IdentityService } from './identity.service';
import { PasswordResetController } from './password-resets.controller';
import { PasswordResetService } from './password-resets.service';
import { Passwords } from './passwords';
import { ServiceClientController } from './service-clients.controller';
import { ServiceClientService } from './service-clients.service';
import { SessionController } from './session.controller';
import { SessionAuthenticator, SessionService } from './sessions';
import { SignInService } from './sign-in.service';

/** Global because the platform's access guard asks it who is calling, on every route. */
@Global()
@Module({
  controllers: [PasswordResetController, ServiceClientController, SessionController],
  providers: [
    IdentityCleanUp,
    IdentityMessages,
    IdentityService,
    PasswordResetService,
    Passwords,
    ServiceClientService,
    SessionAuthenticator,
    SessionService,
    SignInService,
    { provide: Authenticator, useClass: CallerAuthenticator },
  ],
  exports: [IdentityService, Authenticator],
})
export class IdentityModule {}
