import { afterEach, expect, it, vi } from 'vitest';
import { api, unauthorized } from './api';

function respondWith(response: Response) {
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.test/');
  const request = vi.fn<typeof fetch>().mockResolvedValue(response);
  vi.stubGlobal('fetch', request);
  return request;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('loads public data with GET and no bearer token', async () => {
  const request = respondWith(Response.json({ messages: [] }));
  const path = '/api/matches/demo/chat?limit=50';
  await expect(api(path)).resolves.toEqual({ messages: [] });
  const [url, options] = request.mock.calls[0]!;
  expect(url).toBe('https://api.test' + path);
  expect(options?.method).toBe('GET');
  expect(new Headers(options?.headers).has('Authorization')).toBe(false);
  expect(options?.body).toBeUndefined();
});

it("uses the page's own origin when no API URL is configured (the app served by the API server)", async () => {
  vi.stubEnv('NEXT_PUBLIC_API_URL', '');
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ messages: [] }));
  vi.stubGlobal('fetch', request);
  await api('/api/matches/demo/chat?limit=50');
  expect(request.mock.calls[0]![0]).toBe('/api/matches/demo/chat?limit=50');
});

it('posts JSON with the supplied bearer token', async () => {
  const request = respondWith(Response.json({ message: { id: 1 } }, { status: 201 }));
  const body = { text: 'Great catch!' };
  await api('/api/matches/demo/chat', { body, token: 'test-token' });
  const options = request.mock.calls[0]![1];
  const headers = new Headers(options?.headers);
  expect(options?.method).toBe('POST');
  expect(options?.body).toBe(JSON.stringify(body));
  expect(headers.get('Content-Type')).toBe('application/json');
  expect(headers.get('Authorization')).toBe('Bearer test-token');
});

it('notifies the account handler on a 401 even without a JSON error body', async () => {
  const target = new EventTarget();
  const notify = vi.fn();
  target.addEventListener(unauthorized, notify);
  vi.stubGlobal('window', target);
  respondWith(new Response('Unauthorized', { status: 401 }));
  await expect(
    api('/api/matches/demo/chat', { token: 'expired', body: { text: 'Hi' } }),
  ).rejects.toMatchObject({ status: 401, retryAfter: null });
  expect(notify).toHaveBeenCalledTimes(1);
});

it.each([
  ['7', 7],
  ['0', null],
  ['invalid', null],
] as const)('preserves the API error and parses Retry-After %s', async (header, retryAfter) => {
  const error = { code: 'RATE_LIMITED', message: 'Too many requests' };
  respondWith(Response.json({ error }, { status: 429, headers: { 'Retry-After': header } }));
  await expect(api('/api/matches/demo/chat', { body: { text: 'Hi' } })).rejects.toMatchObject({
    status: 429,
    ...error,
    retryAfter,
  });
});
