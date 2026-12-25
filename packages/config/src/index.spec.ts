import { loadEnv } from './index';

const valid = {
  DATABASE_URL: 'postgresql://app:app@127.0.0.1:5480/wardline',
  REDIS_URL: 'redis://127.0.0.1:6480',
  PARTNERS_URL: 'http://localhost:3181',
  PARTNER_WEBHOOK_SECRET_PHARMACY: 'local-pharmacy-secret',
  PARTNER_WEBHOOK_SECRET_LAB: 'local-lab-webhook-secret',
  PARTNER_WEBHOOK_SECRET_CLEARINGHOUSE: 'local-clearinghouse-secret',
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

  it('takes a previous webhook secret only when it is as long as a real one', () => {
    const previous = 'the-secret-before-this';
    expect(loadEnv(valid).PARTNER_WEBHOOK_SECRET_LAB_PREVIOUS).toBeUndefined();
    expect(loadEnv({ ...valid, PARTNER_WEBHOOK_SECRET_LAB_PREVIOUS: previous })).toMatchObject({
      PARTNER_WEBHOOK_SECRET_LAB_PREVIOUS: previous,
    });
    expect(() => loadEnv({ ...valid, PARTNER_WEBHOOK_SECRET_LAB_PREVIOUS: '' })).toThrow(
      /PREVIOUS/,
    );
  });

  it('names what is wrong without printing the value', () => {
    const load = () => loadEnv({ ...valid, PARTNER_WEBHOOK_SECRET_LAB: 'hunter2' });
    expect(load).toThrow(/PARTNER_WEBHOOK_SECRET_LAB/);
    expect(load).not.toThrow(/hunter2/);
  });
});
