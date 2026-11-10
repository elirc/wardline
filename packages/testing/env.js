// Runs in every integration test file, before anything reads the environment.
const { databaseUrl, workerDatabase } = require('./names');

Object.assign(process.env, {
  NODE_ENV: 'test',
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'silent',
  // The same limited role that the application uses everywhere else.
  DATABASE_URL: databaseUrl(workerDatabase(), 'wardline_app'),
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6480',
  QUEUE_PREFIX: workerDatabase(),
  COOKIE_SECURE: 'false',
  // Tests give each caller an address of its own through X-Forwarded-For.
  TRUSTED_PROXIES: '127.0.0.1,::1',
  PARTNERS_URL: 'http://127.0.0.1:9',
  PARTNER_WEBHOOK_SECRET: 'test-webhook-secret',
  PARTNER_WEBHOOK_SECRET_PREVIOUS: 'test-webhook-secret-before',
});
