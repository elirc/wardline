import { SERVICE_CLIENT_PERMISSIONS } from '@wardline/permissions';
import { z } from 'zod';
import { id, instant } from './common';

/**
 * How a key starts. A service sends it as `Authorization: Bearer wl_...`. A key that is wrong,
 * revoked or past its end gets 401 `invalid-api-key`, and the answer does not say which.
 */
export const SERVICE_KEY_PREFIX = 'wl_';

const permissions = z
  .array(z.enum(SERVICE_CLIENT_PERMISSIONS))
  .min(1)
  .transform((names) => [...new Set(names)]);

/** `POST /service-clients`. 409 `service-client-name-taken` if the group ever used the name. */
export const serviceClientCreate = z.object({
  /** Says which system this is, such as "reporting-warehouse". It cannot be changed or reused. */
  name: z.string().trim().min(1).max(80),
  permissions,
});
export type ServiceClientCreate = z.infer<typeof serviceClientCreate>;

/** `POST /service-clients/:id/keys`: a new key for a client that already has one. */
export const serviceKeyCreate = z.object({
  /**
   * How long the client's other keys keep working, so that the service can change over without
   * a gap. 0 ends them at once.
   */
  overlapHours: z.number().int().min(0).max(168).default(24),
});
export type ServiceKeyCreate = z.infer<typeof serviceKeyCreate>;

export const serviceKey = z.object({
  id,
  /** The first characters of the key. Enough to tell two keys apart, and no use for calling. */
  prefix: z.string(),
  createdAt: instant,
  /** When a newer key replaces this one. Null means it works until it is revoked. */
  expiresAt: instant.nullable(),
  revokedAt: instant.nullable(),
  /** Written at most once a minute. */
  lastUsedAt: instant.nullable(),
});
export type ServiceKey = z.infer<typeof serviceKey>;

export const serviceClient = z.object({
  id,
  name: z.string(),
  permissions: z.array(z.enum(SERVICE_CLIENT_PERMISSIONS)),
  createdAt: instant,
  revokedAt: instant.nullable(),
  /** Newest first. */
  keys: z.array(serviceKey),
});
export type ServiceClient = z.infer<typeof serviceClient>;

/** The answer to making a client or a key. `key` is shown this once and cannot be read again. */
export const issuedServiceKey = z.object({ client: serviceClient, key: z.string() });
export type IssuedServiceKey = z.infer<typeof issuedServiceKey>;
