import { PERMISSIONS, STAFF_ROLES } from '@wardline/permissions';
import { z } from 'zod';
import { id } from './common';

/** The cookie that carries the session. Scripts cannot read it. */
export const SESSION_COOKIE = 'wl_session';

/** Reset links in email end in `/reset-password/<token>`, on the web app the person uses. */
export const PASSWORD_RESET_PATH = '/reset-password';

/**
 * Stable `code` values of the identity routes' error answers.
 *
 * | Code | Status | Meaning |
 * | --- | --- | --- |
 * | `invalid-credentials` | 401 | Wrong group, address or password, or a locked account. Never says which |
 * | `mfa-required` | 403 | The session exists and the second step is still to come |
 * | `mfa-code-wrong` | 422 | Not the code we sent. The person may try again |
 * | `mfa-code-spent` | 422 | Too many tries, or too late. The session is over: sign in again for a new code |
 * | `too-many-requests` | 429 | Too many sign-ins from this address. Wait a minute |
 * | `origin-not-allowed` | 403 | A change was sent with a session cookie from a page that is not ours |
 * | `password-reset-not-found` | 404 | The reset link is wrong, used or older than an hour |
 */
export const IDENTITY_ERRORS = [
  'invalid-credentials',
  'mfa-required',
  'mfa-code-wrong',
  'mfa-code-spent',
  'too-many-requests',
  'origin-not-allowed',
  'password-reset-not-found',
] as const;
export type IdentityError = (typeof IDENTITY_ERRORS)[number];

/** The clinic group's slug, as in the sign-in address. */
const group = z.string().trim().toLowerCase().min(1).max(63);
const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
/** A password being chosen. Sign-in accepts whatever was chosen under older rules. */
export const newPassword = z.string().min(12).max(128);

/** `POST /session` */
export const signInRequest = z.object({
  group,
  email,
  password: z.string().min(1).max(128),
  /** Staff and operators use `staff`. Patients use `portal`. The other app answers 401. */
  app: z.enum(['staff', 'portal']),
});
export type SignInRequest = z.infer<typeof signInRequest>;

/** Staff and operators get `mfa-required` and a code by email. Patients are signed in at once. */
export const signInResponse = z.object({ status: z.enum(['mfa-required', 'signed-in']) });
export type SignInResponse = z.infer<typeof signInResponse>;

/** `POST /session/mfa`. The code works for ten minutes and five tries. */
export const mfaRequest = z.object({ code: z.string().regex(/^\d{6}$/, 'Use the six digits') });
export type MfaRequest = z.infer<typeof mfaRequest>;

export const mfaResponse = z.object({ status: z.literal('signed-in') });
export type MfaResponse = z.infer<typeof mfaResponse>;

/**
 * `GET /session`: who is signed in. Before the second step it answers 403 `mfa-required`, and
 * without a session 401 `not-signed-in`.
 */
export const me = z.object({
  accountId: id,
  kind: z.enum(['staff', 'patient', 'operator']),
  displayName: z.string(),
  /** The group being worked in. */
  group: z.object({ id, slug: z.string(), name: z.string() }),
  /** Clinics the person works at. For an operator, every clinic of the group, without roles. */
  clinics: z.array(
    z.object({
      id,
      name: z.string(),
      timeZone: z.string(),
      roles: z.array(z.enum(STAFF_ROLES)),
    }),
  ),
  /** What the person can do somewhere. For hiding screens. The API still checks each request. */
  permissions: z.array(z.enum(PERMISSIONS)),
});
export type Me = z.infer<typeof me>;

/** `POST /password-resets`. Always 202, whether or not the account exists. */
export const passwordResetRequest = z.object({ group, email });
export type PasswordResetRequest = z.infer<typeof passwordResetRequest>;

/** `POST /password-resets/:token`. 204, and every session of the account is signed out. */
export const passwordResetCompletion = z.object({ password: newPassword });
export type PasswordResetCompletion = z.infer<typeof passwordResetCompletion>;
