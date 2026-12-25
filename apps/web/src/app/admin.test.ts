import { afterEach, expect, it, vi } from 'vitest';
import type { Session } from './api';
import { canRun, confirmQuestion, isAdmin, runAction } from './admin';
import { matchStatuses } from './match';

const admin: Session = {
  token: 'admin-token',
  user: { id: 'a1', name: 'Organiser', email: 'admin@example.com', role: 'admin' },
};
const fan: Session = {
  token: 'fan-token',
  user: { id: 'u1', name: 'Asha', email: 'asha@example.com', role: 'fan' },
};

it('shows the bar only to a signed-in admin, never to a fan or a visitor', () => {
  expect(isAdmin(admin)).toBe(true);
  expect(isAdmin(fan)).toBe(false);
  expect(isAdmin(null)).toBe(false);
});

it('asks before Stop and Reset, which change the match for every fan, but not before Start', () => {
  expect(confirmQuestion('stop')).toMatch(/^Stop the match\?/);
  expect(confirmQuestion('reset')).toMatch(/^Reset the match\?/);
  expect(confirmQuestion('start')).toBeNull();
});

it('offers Start unless the match is live, Stop unless it is stopped, and Reset always', () => {
  const allowed = Object.fromEntries(
    matchStatuses.map((status) => [
      status,
      [canRun('start', status), canRun('stop', status), canRun('reset', status)],
    ]),
  );
  expect(allowed).toEqual({
    live: [false, true, true],
    stopped: [true, false, true],
    upcoming: [true, true, true],
    innings_break: [true, true, true],
  });
});

function respondWith(response: Response | Error) {
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.test');
  const request = vi.fn<typeof fetch>();
  if (response instanceof Error) request.mockRejectedValue(response);
  else request.mockResolvedValue(response);
  vi.stubGlobal('fetch', request);
  return request;
}

function apiError(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('posts the action with the admin’s token to the match’s simulate endpoint', async () => {
  const request = respondWith(Response.json({ match: { id: 'demo', status: 'stopped' } }));
  await expect(runAction(admin, 'demo', 'stop')).resolves.toEqual({
    kind: 'done',
    message: 'Match stopped.',
  });
  const [url, options] = request.mock.calls[0]!;
  expect(url).toBe('https://api.test/api/matches/demo/simulate');
  expect(options?.method).toBe('POST');
  expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer admin-token');
  expect(JSON.parse(String(options?.body))).toEqual({ action: 'stop' });
});

it('says what each action did', async () => {
  respondWith(Response.json({ match: { id: 'demo', status: 'live' } }));
  await expect(runAction(admin, 'demo', 'start')).resolves.toEqual({
    kind: 'done',
    message: 'Match started.',
  });
  respondWith(Response.json({ match: { id: 'demo', status: 'live' } }));
  await expect(runAction(admin, 'demo', 'reset')).resolves.toEqual({
    kind: 'done',
    message: 'Match reset: a new match has started.',
  });
});

it('shows the server’s 403 as an error, in the server’s words', async () => {
  respondWith(apiError(403, 'FORBIDDEN', 'Admin access required'));
  await expect(runAction(fan, 'demo', 'start')).resolves.toEqual({
    kind: 'error',
    message: 'Admin access required',
  });
});

it('shows the server’s reason for a 400 or 404 too', async () => {
  respondWith(apiError(404, 'NOT_FOUND', 'Match not found'));
  await expect(runAction(admin, 'gone', 'start')).resolves.toEqual({
    kind: 'error',
    message: 'Match not found',
  });
});

it('reports a 401 as signed out (the account has already been told)', async () => {
  respondWith(apiError(401, 'UNAUTHORIZED', 'Sign in first'));
  await expect(runAction(admin, 'demo', 'reset')).resolves.toEqual({ kind: 'signed-out' });
});

it('gives a plain retry message for a server error or no connection, never internals', async () => {
  const retry = { kind: 'error', message: 'Couldn’t change the match. Try again.' };
  respondWith(apiError(500, 'INTERNAL', 'Something went wrong'));
  await expect(runAction(admin, 'demo', 'stop')).resolves.toEqual(retry);
  respondWith(new TypeError('Failed to fetch'));
  await expect(runAction(admin, 'demo', 'stop')).resolves.toEqual(retry);
});
