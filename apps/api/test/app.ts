import 'reflect-metadata';
import type { ModuleMetadata } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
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
}

/** Starts the real application against this Jest worker's own database. */
export async function startApp({ controllers = [], providers = [], authenticate }: Options = {}) {
  const db = await openTestDatabase();
  const builder = Test.createTestingModule({ imports: [AppModule], controllers, providers });
  if (authenticate) builder.overrideProvider(Authenticator).useValue({ authenticate });
  const module = await builder.compile();
  const app = module.createNestApplication<NestExpressApplication>({
    rawBody: true,
    logger: false,
  });
  configureHttp(app);
  await app.init();

  return {
    app,
    prisma: db.prisma,
    make: factories(db.prisma),
    reset: db.reset,
    http: () => request(app.getHttpServer()),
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
