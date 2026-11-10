import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Params } from 'nestjs-pino';
import type { Env } from './env';

const FRAME = /^\s+at /;
const DATABASE_ERROR = /^(Prisma|DriverAdapterError|DatabaseError)/;
/** The one path that carries a secret. Whoever reads the log must not be able to use the link. */
const RESET_TOKEN = /(\/password-resets\/)[^/]+/;

/**
 * An error as it may appear in a log. Prisma puts rows and arguments in its messages, and a
 * failed check on `patients` would log a name and a date of birth. So a database error keeps
 * only what identifies the fault.
 */
export function describeError(error: unknown, depth = 0): Record<string, unknown> {
  if (!(error instanceof Error)) return { type: typeof error };
  const { code, meta, cause } = error as Error & { code?: unknown; meta?: unknown };
  // The stack starts with the original name even when Nest passes on only the message and stack.
  const fromDatabase =
    [error.name, error.stack].some((text) => DATABASE_ERROR.test(text ?? '')) ||
    'severity' in error;
  const frames = (error.stack ?? '').split('\n').filter((line) => FRAME.test(line));
  return {
    type: error.name,
    ...(typeof code === 'string' && { code }),
    ...(fromDatabase ? faultOf(error, meta) : { message: error.message }),
    stack: frames.join('\n'),
    ...(cause instanceof Error && depth < 3 && { cause: describeError(cause, depth + 1) }),
  };
}

/**
 * Where an error came from, without what it said. For errors raised while handling a partner's
 * message, whose text can quote that message.
 */
export function locateError(error: unknown): Record<string, unknown> {
  const { type, code, stack } = describeError(error);
  return { type, ...(code !== undefined && { code }), ...(stack !== undefined && { stack }) };
}

/** The table and the constraint, which say what went wrong without saying to whom. */
function faultOf(error: Error, meta: unknown) {
  const { modelName, driverAdapterError } = (meta ?? {}) as {
    modelName?: string;
    driverAdapterError?: { cause?: { originalCode?: string; originalMessage?: string } };
  };
  const { originalCode, originalMessage } = driverAdapterError?.cause ?? {};
  const constraint = /constraint "(\w+)"/.exec(originalMessage ?? error.message)?.[1];
  return {
    ...(modelName && { model: modelName }),
    ...(originalCode && { sqlState: originalCode }),
    ...(constraint && { constraint }),
  };
}

/** Request logs hold IDs, the path and the outcome. Never headers, bodies or query strings. */
export function loggerOptions(env: Env): Params {
  return {
    pinoHttp: {
      level: env.LOG_LEVEL,
      genReqId: (_request: IncomingMessage, response: ServerResponse) => {
        const id = randomUUID();
        response.setHeader('x-request-id', id);
        return id;
      },
      autoLogging: { ignore: (request) => request.url?.startsWith('/health') ?? false },
      hooks: {
        // Without a message, pino repeats the error's own, which can hold row values.
        logMethod(args, method) {
          const [entry, message] = args as unknown[];
          const error = entry instanceof Error ? entry : (entry as { err?: unknown } | null)?.err;
          const silent = message === undefined && !(entry as { msg?: unknown } | null)?.msg;
          if (error && silent) {
            const fields = entry instanceof Error ? { err: entry } : (entry as object);
            return method.apply(this, [fields, 'an error was logged without a message']);
          }
          return method.apply(this, args);
        },
      },
      serializers: {
        // pino-http hands over its own description of the error, with the error itself in `raw`.
        err: (error: Error | { raw?: unknown } | null | undefined) =>
          describeError(error instanceof Error ? error : error?.raw),
        req: (request: { id: string; method: string; url: string }) => ({
          id: request.id,
          method: request.method,
          path: request.url.split('?')[0]?.replace(RESET_TOKEN, '$1[token]'),
        }),
        res: (response: { statusCode: number }) => ({ status: response.statusCode }),
      },
    },
  };
}
