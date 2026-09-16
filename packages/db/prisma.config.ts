import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'prisma/config';

const envFile = resolve(__dirname, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  schema: 'prisma/schema',
  migrations: { path: 'prisma/migrations' },
  // Migrations run as the owner of the tables. The application uses DATABASE_URL, a role with
  // fewer rights. `prisma generate` needs neither, and runs in CI without a database.
  datasource: {
    url: process.env.MIGRATE_DATABASE_URL ?? 'postgresql://unset:unset@localhost:1/unset',
  },
});
