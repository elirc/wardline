import type { Problem } from '@wardline/contracts';

/** An error answer from the API. Screens decide what to say from `code`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly problem?: Problem,
  ) {
    super(problem?.detail ?? problem?.title ?? 'Something went wrong');
  }

  /** The message for one form field, if the API complained about it. */
  field(path: string): string | undefined {
    return this.problem?.fields?.find((field) => field.path === path)?.message;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Makes it safe to send the same payment or booking twice. */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

/** Calls the API on this app's own origin. The session cookie goes along by itself. */
export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, idempotencyKey, signal } = options;
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers: {
        accept: 'application/json',
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(idempotencyKey && { 'idempotency-key': idempotencyKey }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, 'offline');
  }
  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => null);
  if (response.ok) return data as T;
  const problem = data as Problem | null;
  throw new ApiError(response.status, problem?.code ?? 'unreadable', problem ?? undefined);
}
