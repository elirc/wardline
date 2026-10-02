import { Controller, HttpCode, Param, Post, Req } from '@nestjs/common';
import {
  passwordResetCompletion,
  passwordResetRequest,
  type PasswordResetCompletion,
  type PasswordResetRequest,
} from '@wardline/contracts';
import type { Request } from 'express';
import { Public } from '../../platform/access';
import { callerOf } from '../../platform/rate-limit';
import { ZodBody } from '../../platform/validation';
import { PasswordResetService } from './password-resets.service';

/** For people who cannot sign in, so nothing here asks for a session. */
@Public()
@Controller('password-resets')
export class PasswordResetController {
  constructor(private readonly resets: PasswordResetService) {}

  @Post()
  @HttpCode(202)
  async request(
    @ZodBody(passwordResetRequest) body: PasswordResetRequest,
    @Req() request: Request,
  ) {
    await this.resets.request(body, callerOf(request.ip));
  }

  @Post(':token')
  @HttpCode(204)
  async complete(
    @Param('token') token: string,
    @ZodBody(passwordResetCompletion) body: PasswordResetCompletion,
  ) {
    await this.resets.complete(token, body.password);
  }
}
