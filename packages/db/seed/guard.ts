/** Set by docker-compose.yml, CI and .env.example, and nowhere else. */
export const SEED_SWITCH = 'SEED_DEVELOPMENT_DATABASE';

/**
 * The seed writes accounts whose password is printed in the README, a system admin among them,
 * and nothing removes them afterwards. So it runs only where somebody has said that the
 * database is for development. NODE_ENV cannot say that: the image always runs as production.
 */
export function assertSeedAllowed(env: Record<string, string | undefined>): void {
  if (env[SEED_SWITCH] === 'yes') return;
  throw new Error(
    `The seed creates accounts with a public password, so it runs only on a development ` +
      `database. Set ${SEED_SWITCH}=yes to say that this is one.`,
  );
}
