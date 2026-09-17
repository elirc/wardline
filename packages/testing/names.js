const { createHash } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

const adminUrl =
  process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://wardline:wardline@127.0.0.1:5480/postgres';

const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 8);

// Two checkouts on one machine must not drop each other's test databases.
const prefix = `wl_test_${digest(resolve(__dirname, '../..'))}`;

/** The template is rebuilt only when a migration changes. */
function templateName() {
  const migrations = join(__dirname, '../db/prisma/migrations');
  const sql = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => name + readFileSync(join(migrations, name, 'migration.sql'), 'utf8'));
  return `${prefix}_template_${digest(sql.join('\n'))}`;
}

function databaseUrl(database, role) {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  if (role) Object.assign(url, { username: role, password: role });
  return url.toString();
}

const workerDatabase = (id = process.env.JEST_WORKER_ID ?? '1') => `${prefix}_w${id}`;

module.exports = { adminUrl, databaseUrl, prefix, templateName, workerDatabase };
