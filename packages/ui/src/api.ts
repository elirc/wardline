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
  // The server has answered, so a change was probably made even if the rest never arrives.
  const text = await response.text().catch((error: unknown) => {
    if (signal?.aborted) throw error;
    throw new ApiError(response.status, 'unreadable');
  });
  // Null and not undefined, which React Query takes for a failed query.
  if (response.ok && text === '') return null as T;
  const data = parse(text);
  if (response.ok && data !== undefined) return data as T;
  // A proxy or a sign-in page may answer with HTML.
  const problem = isProblem(data) ? data : undefined;
  throw new ApiError(response.status, problem?.code ?? 'unreadable', problem);
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isProblem(data: unknown): data is Problem {
  return typeof (data as Problem | null | undefined)?.code === 'string';
}
