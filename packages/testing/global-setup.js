// Builds one migrated template database per checkout. Each Jest worker gets a copy of it, so
// suites can run at the same time without sharing rows.
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { Client } = require('pg');
const { adminUrl, databaseUrl, prefix, templateName } = require('./names');

module.exports = async () => {
  const template = templateName();
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    const { rows } = await admin.query('SELECT datname FROM pg_database WHERE datname LIKE $1', [
      `${prefix}%`,
    ]);
    const existing = rows.map((row) => row.datname);
    for (const name of existing.filter((name) => name !== template)) {
      await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    }
    if (existing.includes(template)) return;

    const building = `${prefix}_building`;
    await admin.query(`CREATE DATABASE "${building}"`);
    const db = join(__dirname, '../db');
    const prisma = require.resolve('prisma/build/index.js', { paths: [db] });
    execFileSync(process.execPath, [prisma, 'migrate', 'deploy'], {
      cwd: db,
      env: { ...process.env, MIGRATE_DATABASE_URL: databaseUrl(building) },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    // Roles belong to the whole server, and another checkout may be doing the same.
    await admin.query('SELECT pg_advisory_lock(480480)');
    await admin.query("ALTER ROLE wardline_app LOGIN PASSWORD 'wardline_app'");
    await admin.query('SELECT pg_advisory_unlock(480480)');
    await admin.query(`ALTER DATABASE "${building}" RENAME TO "${template}"`);
  } finally {
    await admin.end();
  }
};
