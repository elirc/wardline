import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { SERVICE_KEY_PREFIX } from '@wardline/contracts';

/** A session or reset token: 256 random bits. Only its hash is stored. */
export const newToken = () => randomBytes(32).toString('base64url');

/** A service client's key. As long as a session token, and easy to recognise by its start. */
export const newServiceKey = () => `${SERVICE_KEY_PREFIX}${newToken()}`;

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const newCode = () => randomInt(0, 1_000_000).toString().padStart(6, '0');

/** Tied to the session, so a code is of no use to any other sign-in. */
export const hashCode = (sessionId: string, code: string) => hashToken(`${sessionId}:${code}`);

export function sameHash(left: string, right: string): boolean {
  const [a, b] = [Buffer.from(left), Buffer.from(right)];
  return a.length === b.length && timingSafeEqual(a, b);
}
