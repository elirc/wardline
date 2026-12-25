import 'reflect-metadata';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { ModuleMetadata } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { SESSION_COOKIE } from '@wardline/contracts';
import type { Account } from '@wardline/db';
import type { DomainEvent } from '@wardline/events';
import { factories, openTestDatabase } from '@wardline/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { Authenticator } from '../src/platform/access';
import type { TenantContext } from '../src/platform/context';
import { EventDelivery } from '../src/platform/event-delivery';
import { EventRegistry } from '../src/platform/events';
import { configureHttp } from '../src/platform/http';

interface Options extends Pick<ModuleMetadata, 'controllers' | 'providers'> {
  /** Replaces sign-in, for tests that are not about signing in. */
  authenticate?: Authenticator['authenticate'];
  /** Providers to swap for a stand-in, as `[token, value]`. */
  replace?: [unknown, unknown][];
}

/** What a browser on the staff app sends with every change. */
export const STAFF_ORIGIN = 'http://localhost:5180';

/** Starts the real application against this Jest worker's own database. */
export async function startApp(options: Options = {}) {
  const { controllers = [], providers = [], authenticate, replace = [] } = options;
  const db = await openTestDatabase();
  const builder = Test.createTestingModule({ imports: [AppModule], controllers, providers });
  if (authenticate) builder.overrideProvider(Authenticator).useValue({ authenticate });
  for (const [token, value] of replace) builder.overrideProvider(token).useValue(value);
  const module = await builder.compile();
  const app = module.createNestApplication<NestExpressApplication>({
    rawBody: true,
    logger: false,
  });
  configureHttp(app);
  await app.init();
  // Callers nobody has recognised are counted by address, and counters outlive a test file.
  // An address per app keeps one file's requests out of the next file's limit.
  const address = `10.${randomInt(1, 250)}.${randomInt(1, 250)}.${randomInt(1, 250)}`;

  return {
    app,
    prisma: db.prisma,
    make: factories(db.prisma),
    reset: db.reset,
    /** A caller without cookies. Set `X-Forwarded-For` on a request to come from elsewhere. */
    http: () => request.agent(app.getHttpServer()).set('X-Forwarded-For', address),
    /**
     * The Cookie header of a new session for this account, as if the person had just signed
     * in. `group` is the group an operator works in, and `mfa: false` stops before the code.
     */
    cookieFor: async (
      account: Pick<Account, 'id' | 'clinicGroupId'>,
      { group = account.clinicGroupId, mfa = true } = {},
    ) => {
      const token = randomBytes(32).toString('base64url');
      await db.prisma.session.create({
        data: {
          clinicGroupId: group,
          accountId: account.id,
          tokenHash: createHash('sha256').update(token).digest('hex'),
          mfaVerifiedAt: mfa ? new Date() : null,
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      });
      return `${SESSION_COOKIE}=${token}`;
    },
    /** Delivers waiting events to their consumers now, without Redis. Returns how many. */
    flushEvents: async () => {
      const consumers = [...app.get(EventRegistry).scan().consumers.keys()];
      const waiting = await db.prisma.outboxEvent.findMany({
        where: { publishedAt: null },
        orderBy: { occurredAt: 'asc' },
      });
      for (const row of waiting) {
        const event = {
          ...row,
          occurredAt: row.occurredAt.toISOString(),
        } as unknown as DomainEvent;
        for (const name of consumers) await app.get(EventDelivery).deliver(name, event);
        await db.prisma.outboxEvent.update({
          where: { id: row.id },
          data: { publishedAt: new Date() },
        });
      }
      return waiting.length;
    },
    stop: async () => {
      await app.close();
      await db.close();
    },
  };
}

export type TestApp = Awaited<ReturnType<typeof startApp>>;
export type { TenantContext };
