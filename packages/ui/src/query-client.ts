import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

/** Tries again when the network or the server had a problem, and never when the answer was no. */
export function shouldRetry(failures: number, error: unknown): boolean {
  const refused = error instanceof ApiError && error.status >= 400 && error.status < 500;
  return !refused && failures < 2;
}

/**
 * `networkMode: 'always'` because the default holds everything back while the browser is
 * offline. A paused save would be sent later, when nobody is looking, and once per click. We
 * would rather fail at once and say why.
 */
export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        networkMode: 'always',
        refetchOnReconnect: true,
        retry: shouldRetry,
        staleTime: 15_000,
      },
      mutations: { networkMode: 'always', retry: false },
    },
  });
}
