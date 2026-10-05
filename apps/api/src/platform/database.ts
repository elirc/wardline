import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createPrismaClient, scopeToGroup, type Db, type PrismaClient } from '@wardline/db';
import type { TenantContext } from './context';
import { ENV, type Env } from './env';

type AfterTransaction = (db: Db) => Promise<void>;

/** The only way to reach the database. Domain code uses `for` or `transaction`. */
@Injectable()
export class Database implements OnApplicationShutdown {
  /** Not scoped to a group. For the platform, sign-in and jobs that visit every group. */
  readonly unscoped: PrismaClient;
  private readonly scoped = new Map<string, PrismaClient>();
  /** What has to happen once each open transaction has ended, by its client. */
  private readonly waiting = new WeakMap<Db, AfterTransaction[]>();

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
  async transaction<T>(
    ctx: Pick<TenantContext, 'clinicGroupId'>,
    work: (tx: Db) => Promise<T>,
  ): Promise<T> {
    const client = this.for(ctx);
    const after: AfterTransaction[] = [];
    const run = (tx: Db) => {
      this.waiting.set(tx, after);
      return work(tx);
    };
    try {
      return await client.$transaction(run, { maxWait: 5_000, timeout: 10_000 });
    } finally {
      // The transaction has given its connection back, so these need no second one. If one
      // fails, its error replaces the outcome: the caller must not answer without it.
      for (const write of after) await write(client);
    }
  }

  /**
   * Runs `write` when the transaction that `tx` belongs to has ended, whether it committed or
   * rolled back, and before `transaction` returns or throws. With a client that is not inside
   * one of our transactions, it runs now, through that client.
   */
  async afterTransaction(tx: Db, write: AfterTransaction): Promise<void> {
    const after = this.waiting.get(tx);
    if (after) after.push(write);
    else await write(tx);
  }

  async onApplicationShutdown() {
    await this.unscoped.$disconnect();
  }
}
