import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createPrismaClient, scopeToGroup, type Db, type PrismaClient } from '@wardline/db';
import type { TenantContext } from './context';
import { ENV, type Env } from './env';

/** The only way to reach the database. Domain code uses `for` or `transaction`. */
@Injectable()
export class Database implements OnApplicationShutdown {
  /** Not scoped to a group. For the platform, sign-in and jobs that visit every group. */
  readonly unscoped: PrismaClient;
  private readonly scoped = new Map<string, PrismaClient>();

  constructor(@Inject(ENV) env: Env) {
    this.unscoped = createPrismaClient(env.DATABASE_URL, { poolSize: env.DATABASE_POOL_SIZE });
  }

  /** A client that sees the caller's clinic group and nothing else. */
  for(ctx: Pick<TenantContext, 'clinicGroupId'>): PrismaClient {
    let client = this.scoped.get(ctx.clinicGroupId);
    if (!client) {
      client = scopeToGroup(this.unscoped, ctx.clinicGroupId);
      this.scoped.set(ctx.clinicGroupId, client);
    }
    return client;
  }

  /** Runs work in one transaction, scoped to the caller's group. */
  transaction<T>(
    ctx: Pick<TenantContext, 'clinicGroupId'>,
    work: (tx: Db) => Promise<T>,
  ): Promise<T> {
    return this.for(ctx).$transaction(work, { maxWait: 5_000, timeout: 10_000 });
  }

  async onApplicationShutdown() {
    await this.unscoped.$disconnect();
  }
}
