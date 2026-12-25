export type Session = {
  token: string;
  user: { id: string; name: string; email: string; role: 'fan' | 'admin' };
};

export type Leader = {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictions: number;
  exact: number;
  close: number;
};

export const unauthorized = 'krikbuzz:unauthorized';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryAfter: number | null,
  ) {
    super(message);
  }
}

type Options = { body?: object; token?: string; signal?: AbortSignal };

export async function api<T>(path: string, { body, token, signal }: Options = {}): Promise<T> {
  // Without NEXT_PUBLIC_API_URL the page was served by the API server itself (one link for
  // both), so paths stay relative to the page's own origin.
  const base = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, '');
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.ok) return response.json();
  if (response.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(unauthorized));
  }
  const { error } = (await response.json().catch(() => null)) ?? {};
  const wait = Number(response.headers.get('Retry-After'));
  throw new ApiError(
    response.status,
    error?.code ?? '',
    error?.message ?? 'Request failed. Please try again.',
    Number.isFinite(wait) && wait > 0 ? wait : null,
  );
}
