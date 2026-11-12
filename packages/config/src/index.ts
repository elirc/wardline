import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);
const secret = z.string().min(16);
const address = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]);
const list = (text: string) =>
  text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),
  /** The application's own database role, which cannot change audit rows. */
  DATABASE_URL: z.url(),
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(50).default(10),
  REDIS_URL: z.url(),
  QUEUE_PREFIX: z.string().min(1).default('wardline'),
  API_PORT: port.default(3180),
  /**
   * Addresses or ranges of our own reverse proxies, separated by commas. Only they are believed
   * when they say who the caller is. Empty means the API is reached directly.
   */
  TRUSTED_PROXIES: z.string().default('').transform(list).pipe(z.array(address)),
  STAFF_WEB_ORIGIN: z.url().default('http://localhost:5180'),
  PORTAL_WEB_ORIGIN: z.url().default('http://localhost:5181'),
  /** Secure cookies need HTTPS, which local development does not have. */
  COOKIE_SECURE: z.stringbool().default(true),
  PARTNERS_URL: z.url(),
  /**
   * Each partner signs its webhooks with its own secret, so one partner cannot speak for
   * another. A `_PREVIOUS` one is still accepted while that partner moves to a new secret.
   */
  PARTNER_WEBHOOK_SECRET_PHARMACY: secret,
  PARTNER_WEBHOOK_SECRET_PHARMACY_PREVIOUS: secret.optional(),
  PARTNER_WEBHOOK_SECRET_LAB: secret,
  PARTNER_WEBHOOK_SECRET_LAB_PREVIOUS: secret.optional(),
  PARTNER_WEBHOOK_SECRET_CLEARINGHOUSE: secret,
  PARTNER_WEBHOOK_SECRET_CLEARINGHOUSE_PREVIOUS: secret.optional(),
  FILES_DIR: z.string().min(1).default('./tmp/files'),
});

export type Env = z.infer<typeof schema>;

/** Reads and checks the environment once at start-up. Reports names only, never values. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`);
  throw new Error(`The environment is not valid.\n  ${problems.join('\n  ')}`);
}
