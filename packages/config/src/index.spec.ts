import { loadEnv } from './index';

const valid = {
  DATABASE_URL: 'postgresql://app:app@127.0.0.1:5480/wardline',
  REDIS_URL: 'redis://127.0.0.1:6480',
  PARTNERS_URL: 'http://localhost:3181',
  PARTNER_WEBHOOK_SECRET: 'local-webhook-secret',
};

describe('loadEnv', () => {
  it('fills in defaults and converts numbers', () => {
    expect(loadEnv({ ...valid, API_PORT: '4000' })).toMatchObject({
      API_PORT: 4000,
      COOKIE_SECURE: true,
      QUEUE_PREFIX: 'wardline',
    });
  });

  it('understands false', () => {
    expect(loadEnv({ ...valid, COOKIE_SECURE: 'false' }).COOKIE_SECURE).toBe(false);
  });

  it('names what is wrong without printing the value', () => {
    const load = () => loadEnv({ ...valid, PARTNER_WEBHOOK_SECRET: 'hunter2' });
    expect(load).toThrow(/PARTNER_WEBHOOK_SECRET/);
    expect(load).not.toThrow(/hunter2/);
  });
});
