import { createPrismaClient, type PrismaClient } from '@wardline/db';
import { Client } from 'pg';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const names = require('../names') as {
  adminUrl: string;
  databaseUrl(database: string): string;
  templateName(): string;
  workerDatabase(): string;
};

export interface TestDatabase {
  /** Connects as the owner and sees every group. For arranging and checking, not for the app. */
  prisma: PrismaClient;
  /** Empties every table. Call it before each test, so a failure can still be inspected. */
  reset(): Promise<void>;
  close(): Promise<void>;
}

/** Connects to this Jest worker's own database, and creates it from the template if needed. */
export async function openTestDatabase(): Promise<TestDatabase> {
  const name = names.workerDatabase();
  const admin = new Client({ connectionString: names.adminUrl });
  await admin.connect();
  try {
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (existing.rowCount === 0) {
      // Only one session at a time may copy a template.
      await admin.query('SELECT pg_advisory_lock(480481)');
      await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${names.templateName()}"`);
    }
  } finally {
    await admin.end();
  }

  const prisma = createPrismaClient(names.databaseUrl(name), { poolSize: 5 });
  const tables = await prisma.$queryRaw<{ name: string }[]>`
    SELECT quote_ident(tablename) AS name FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = tables.map((table) => table.name).join(', ');

  return {
    prisma,
    reset: async () => {
      await prisma.$executeRawUnsafe(`TRUNCATE ${list} CASCADE`);
    },
    close: () => prisma.$disconnect(),
  };
}

export * from './factories';
