import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createPrismaClient, scopeToGroup, type Db, type PrismaClient } from '@wardline/db';
import type { TenantContext } from './context';
import { ENV, type Env } from './env';

type KeptWrite = (db: Db) => Promise<void>;

/** The only way to reach the database. Domain code uses `for` or `transaction`. */
@Injectable()
export class Database implements OnApplicationShutdown {
  /** Not scoped to a group. For the platform, sign-in and jobs that visit every group. */
  readonly unscoped: PrismaClient;
  private readonly scoped = new Map<string, PrismaClient>();
  /** The writes each open transaction has been given to keep, by its client. */
  private readonly keeping = new WeakMap<Db, KeptWrite[]>();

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

  /**
   * Runs work in one transaction, scoped to the caller's group. Writes that were given to
   * `keep` meanwhile are made as its last step, so they commit with it. If it rolls back
   * instead, they are made afterwards, on the connection it gave back.
   */
  async transaction<T>(
    ctx: Pick<TenantContext, 'clinicGroupId'>,
    work: (tx: Db) => Promise<T>,
  ): Promise<T> {
    const client = this.for(ctx);
    const kept: KeptWrite[] = [];
    const run = async (tx: Db) => {
      this.keeping.set(tx, kept);
      try {
        const result = await work(tx);
        for (const write of kept) await write(tx);
        return result;
      } finally {
        // From here on `keep` refuses this client, so nothing is added to a list nobody reads.
        this.keeping.delete(tx);
      }
    };
    try {
      return await client.$transaction(run, { maxWait: 5_000, timeout: 10_000 });
    } catch (error) {
      // Rolled back, and whatever had been written inside went with it. Every write gets its
      // try. If one fails, that is the error: the caller must not answer without it.
      const failures: unknown[] = [];
      for (const write of kept) await write(client).catch((failure) => failures.push(failure));
      throw failures.length > 0 ? failures[0] : error;
    }
  }

  /**
   * Takes a write that has to happen whatever becomes of the transaction `tx` belongs to, such
   * as the audit entry for a read. See `transaction`. With a client that is not in a
   * transaction, the write is made now.
   *
   * A transaction that was not started by `transaction`, or that has ended, is refused: the
   * write would be lost with it, or go nowhere, and nobody would notice.
   */
  async keep(tx: Db, write: KeptWrite): Promise<void> {
    const kept = this.keeping.get(tx);
    if (kept) {
      kept.push(write);
    } else if (tx === this.unscoped || [...this.scoped.values()].some((own) => own === tx)) {
      await write(tx);
    } else {
      throw new Error(
        'This transaction has ended, or was not started by Database.transaction, so a write that must outlive it cannot be kept',
      );
    }
  }

  /**
   * Whether `tx` is inside a transaction that `transaction` opened. A row lock lasts only that
   * long, so code that relies on one asks first.
   */
  inTransaction(tx: Db): boolean {
    return this.keeping.has(tx);
  }

  async onApplicationShutdown() {
    await this.unscoped.$disconnect();
  }
}
