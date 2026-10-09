import { assertSeedAllowed } from './guard';

describe('assertSeedAllowed', () => {
  it('lets the seed run where the database is named as one for development', () => {
    expect(() => assertSeedAllowed({ SEED_DEVELOPMENT_DATABASE: 'yes' })).not.toThrow();
  });

  it.each([
    ['nothing is set', {}],
    ['only the database is set', { DATABASE_URL: 'postgresql://app:app@db.internal/wardline' }],
    ['the switch is empty', { SEED_DEVELOPMENT_DATABASE: '' }],
    ['the switch says something else', { SEED_DEVELOPMENT_DATABASE: 'no' }],
    ['the switch is merely truthy', { SEED_DEVELOPMENT_DATABASE: 'true' }],
    ['only NODE_ENV says so', { NODE_ENV: 'development' }],
  ])('refuses when %s', (_case, env) => {
    expect(() => assertSeedAllowed(env)).toThrow(/SEED_DEVELOPMENT_DATABASE=yes/);
  });
});
