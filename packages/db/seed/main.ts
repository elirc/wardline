// `pnpm seed`, and the `seed` service in docker-compose.yml.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPrismaClient } from '../src';
import { assertSeedAllowed } from './guard';
import { seed } from './seed';
import { SMALL } from './shape';

async function main() {
  const envFile = resolve(__dirname, '../../../.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  assertSeedAllowed(process.env);
  // The application's own role is enough, and using it shows that the seed needs no more.
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env first.');

  const prisma = createPrismaClient(url, { poolSize: 2 });
  try {
    const counts = await seed(prisma, SMALL);
    for (const [table, { built, inserted }] of Object.entries(counts)) {
      console.log(`${table.padEnd(18)} ${String(built).padStart(7)} rows, ${inserted} new`);
    }
    console.log(`Everyone signs in with the password "${SMALL.password}".`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
