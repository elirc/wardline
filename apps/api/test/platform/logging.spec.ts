import { loadEnv } from '@wardline/config';
import { factories, openTestDatabase, type TestDatabase } from '@wardline/testing';
import type { Options } from 'pino-http';
import pino, { type LoggerOptions } from 'pino';
import { loggerOptions } from '../../src/platform/logging';

describe('what an error leaves in the log', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await openTestDatabase();
  });
  afterAll(() => database.close());

  const logged = (write: (log: pino.Logger) => void) => {
    let line = '';
    const options = loggerOptions({ ...loadEnv(), LOG_LEVEL: 'info' }).pinoHttp as Options;
    write(pino(options as LoggerOptions, { write: (text: string) => (line += text) }));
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
});
