import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from './generated/client';

export * from './generated/client';
export * from './tenant';

/** What a service needs to run queries, whether or not it is inside a transaction. */
export type Db = Prisma.TransactionClient;

export function createPrismaClient(connectionString: string, options: { poolSize?: number } = {}) {
  const adapter = new PrismaPg({ connectionString, max: options.poolSize ?? 10 });
  return new PrismaClient({ adapter });
}
