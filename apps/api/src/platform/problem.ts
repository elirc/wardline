import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Problem } from '@wardline/contracts';
import type { Request, Response } from 'express';

const TITLES: Record<number, string> = {
  400: 'The request is not valid',
  401: 'Sign in to continue',
  403: 'You do not have access to this',
  404: 'Not found',
  409: 'This conflicts with the current state',
  413: 'The request is too large',
  415: 'This type of content is not supported',
  422: 'This cannot be done',
  429: 'Too many requests',
  503: 'Not ready yet',
};

/** An error that the caller can act on. `code` is stable. Messages never repeat input. */
export class ProblemError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail?: string,
    readonly fields?: Problem['fields'],
    /** Extra members of the body (RFC 9457, section 3.2). IDs and facts, never input. */
    readonly extensions?: Readonly<Record<string, unknown>>,
    /** Sent with the answer, such as `Retry-After`. */
    readonly headers?: Record<string, string>,
  ) {
    super(detail ?? code);
  }
}

export const notFound = (what: string) => new ProblemError(404, `${what}-not-found`);
export const forbidden = (detail?: string) => new ProblemError(403, 'forbidden', detail);
export const unauthenticated = () => new ProblemError(401, 'not-signed-in');
export const conflict = (code: string, detail?: string) => new ProblemError(409, code, detail);
export const unprocessable = (code: string, detail?: string) => new ProblemError(422, code, detail);

function describe(error: unknown): Omit<Problem, 'type' | 'title'> {
  if (error instanceof ProblemError) {
    const { status, code, detail, fields, extensions } = error;
    return { ...extensions, status, code, ...(detail && { detail }), ...(fields && { fields }) };
  }
  if (error instanceof HttpException) {
    const status = error.getStatus();
    return { status, code: status === 404 ? 'route-not-found' : `http-${status}` };
  }
  // Express and body-parser throw plain errors that carry a status.
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return { status, code: `http-${status}` };
  }
  return { status: 500, code: 'internal-error' };
}

/** Turns every error into application/problem+json. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemFilter.name);

  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const request = http.getRequest<Request & { id?: string }>();
    const response = http.getResponse<Response>();
    const problem = describe(error);
    if (problem.status >= 500) this.logger.error({ err: error, msg: 'request failed' });
    if (response.headersSent) return;
    if (error instanceof ProblemError && error.headers) response.set(error.headers);
    response
      .status(problem.status)
      .type('application/problem+json')
      .send({
        type: 'about:blank',
        title: TITLES[problem.status] ?? 'Something went wrong',
        ...problem,
        ...(request.id && { requestId: request.id }),
      });
  }
}
