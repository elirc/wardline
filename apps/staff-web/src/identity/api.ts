import type { Me } from '@wardline/contracts';
import { api, ApiError } from '@wardline/ui';

export interface Credentials {
  group: string;
  email: string;
  password: string;
}

interface SignInAnswer {
  status: 'mfa-required' | 'signed-in';
}

export const signIn = (credentials: Credentials) =>
  api<SignInAnswer>('/session', { method: 'POST', body: { ...credentials, app: 'staff' } });

export const confirmCode = (code: string) =>
  api<SignInAnswer>('/session/mfa', { method: 'POST', body: { code } });

export interface Session {
  /** The person who is signed in, or null when nobody is. */
  me: Me | null;
  /** The password was accepted and the code is still to come. */
  codeNeeded?: boolean;
}

export async function fetchSession(signal?: AbortSignal): Promise<Session> {
  try {
    return { me: await api<Me>('/session', { signal }) };
  } catch (error) {
    if (error instanceof ApiError && error.code === 'not-signed-in') return { me: null };
    if (error instanceof ApiError && error.code === 'mfa-required') {
      return { me: null, codeNeeded: true };
    }
    throw error;
  }
}

export const signOut = () => api<null>('/session', { method: 'DELETE' });

export const requestPasswordReset = (account: Pick<Credentials, 'group' | 'email'>) =>
  api<null>('/password-resets', { method: 'POST', body: account });

export const setPassword = (token: string, password: string) =>
  api<null>(`/password-resets/${encodeURIComponent(token)}`, {
    method: 'POST',
    body: { password },
  });
