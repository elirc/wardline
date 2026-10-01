import { Global, Module } from '@nestjs/common';
import { Authenticator } from '../../platform/access';
import { IdentityMessages } from './identity.messages';
import { IdentityService } from './identity.service';
import { PasswordResetController } from './password-resets.controller';
import { PasswordResetService } from './password-resets.service';
import { Passwords } from './passwords';
import { SessionController } from './session.controller';
import { SessionAuthenticator, SessionService } from './sessions';
import { SignInService } from './sign-in.service';

/** Global because the platform's access guard asks it who is calling, on every route. */
@Global()
@Module({
  controllers: [PasswordResetController, SessionController],
  providers: [
    IdentityMessages,
    IdentityService,
    PasswordResetService,
    Passwords,
    SessionService,
    SignInService,
    { provide: Authenticator, useClass: SessionAuthenticator },
  ],
  exports: [IdentityService, Authenticator],
})
export class IdentityModule {}
