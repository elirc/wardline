import { Controller, Delete, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import {
  mfaRequest,
  SESSION_COOKIE,
  signInRequest,
  type Me,
  type MfaRequest,
  type MfaResponse,
  type SignInRequest,
  type SignInResponse,
} from '@wardline/contracts';
import type { CookieOptions, Request, Response } from 'express';
import { Public } from '../../platform/access';
import { ENV, type Env } from '../../platform/env';
import { callerOf } from '../../platform/rate-limit';
import { ZodBody } from '../../platform/validation';
import { SignInService } from './sign-in.service';

/**
 * Public to the access guard, because these routes read the cookie themselves: they must work
 * before the second step, when the guard refuses the session everywhere else.
 */
@Public()
@Controller('session')
export class SessionController {
  private readonly cookie: CookieOptions;

  constructor(
    private readonly signIns: SignInService,
    @Inject(ENV) env: Env,
  ) {
    // No lifetime: the browser drops it when it closes, which suits a shared computer.
    this.cookie = { httpOnly: true, secure: env.COOKIE_SECURE, sameSite: 'lax', path: '/api' };
  }

  @Post()
  @HttpCode(200)
  async signIn(
    @ZodBody(signInRequest) body: SignInRequest,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SignInResponse> {
    const caller = callerOf(request.ip);
    const { token, status } = await this.signIns.signIn(body, caller, tokenOf(request));
    response.cookie(SESSION_COOKIE, token, this.cookie);
    return { status };
  }

  @Post('mfa')
  @HttpCode(200)
  async mfa(@ZodBody(mfaRequest) body: MfaRequest, @Req() request: Request): Promise<MfaResponse> {
    await this.signIns.verifyMfa(tokenOf(request), body.code);
    return { status: 'signed-in' };
  }

  @Get()
  me(@Req() request: Request): Promise<Me> {
    return this.signIns.me(tokenOf(request));
  }

  @Delete()
  @HttpCode(204)
  async signOut(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    await this.signIns.signOut(tokenOf(request));
    response.clearCookie(SESSION_COOKIE, this.cookie);
  }
}

const tokenOf = (request: Request): unknown => request.cookies?.[SESSION_COOKIE];
