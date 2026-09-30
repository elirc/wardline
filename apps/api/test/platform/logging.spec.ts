import { loadEnv } from '@wardline/config';
import { factories, openTestDatabase, type TestDatabase } from '@wardline/testing';
import type { Logger } from 'pino';
import { pinoHttp, type Options } from 'pino-http';
import { loggerOptions } from '../../src/platform/logging';

describe('what an error leaves in the log', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await openTestDatabase();
  });
  afterAll(() => database.close());

  // Through pino-http, as in the running server, because it wraps the serializers.
  const logged = (write: (log: Logger) => void) => {
    let line = '';
    const options = loggerOptions({ ...loadEnv(), LOG_LEVEL: 'info' }).pinoHttp as Options;
    write(pinoHttp(options, { write: (text: string) => (line += text) }).logger as Logger);
    return { line, entry: JSON.parse(line) };
  };
  const failureOf = async (work: Promise<unknown>) => {
    const error = await work.then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  };

  it('keeps the row out when a database check fails', async () => {
    const make = factories(database.prisma);
    const group = await make.group();
    const error = await failureOf(make.staff(group, [], { email: 'Jane.Example@example.com' }));
    const { line, entry } = logged((log) => log.error({ err: error }));
    expect(line).not.toContain('Jane.Example');
    expect(entry.err).toMatchObject({
      type: 'PrismaClientKnownRequestError',
      model: 'Account',
      constraint: 'accounts_email_lower_case',
    });
    expect(entry.err.stack).toContain('at ');
  });

  it('keeps the row out when Nest passes on the message and the stack as text', () => {
    const error = new Error('Failing row contains (Jane Example)');
    error.stack = `PrismaClientKnownRequestError: ${error.message}\n    at probe (probe.ts:1:1)`;
    const { line, entry } = logged((log) => log.error({ err: error }));
    expect(line).not.toContain('Jane');
    expect(entry.err.stack).toContain('probe.ts');
  });

  it.each([null, undefined, 'text'])('does not fail when the error is %p', (err) => {
    expect(logged((log) => log.error({ err }, 'lost')).entry.msg).toBe('lost');
  });

  it('keeps the arguments out when a query is not valid', async () => {
    const data = { slug: 'jane-example', nonsense: true } as never;
    const error = await failureOf((async () => database.prisma.clinicGroup.create({ data }))());
    const { line, entry } = logged((log) => log.error(error));
    expect(line).not.toContain('jane-example');
    expect(entry.err.type).toBe('PrismaClientValidationError');
  });

  it('keeps the message of our own errors, and of an error they wrap', () => {
    const error = new Error('no such queue', { cause: new RangeError('too far') });
    const { entry } = logged((log) => log.error({ err: error, queue: 'x' }, 'job failed'));
    expect(entry).toMatchObject({
      msg: 'job failed',
      queue: 'x',
      err: { type: 'Error', message: 'no such queue', cause: { message: 'too far' } },
    });
  });

  it('hides the token of a reset link in the request log', () => {
    const { serializers } = loggerOptions(loadEnv()).pinoHttp as Options;
    const request = { id: '1', method: 'POST', url: '/api/v1/password-resets/s3cret-token?x=1' };
    expect(serializers?.req?.(request)).toEqual({
      id: '1',
      method: 'POST',
      path: '/api/v1/password-resets/[token]',
    });
    expect(serializers?.req?.({ ...request, url: '/api/v1/password-resets' })).toMatchObject({
      path: '/api/v1/password-resets',
    });
  });
});
