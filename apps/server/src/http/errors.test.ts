import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AppError, errorHandler, notFound } from './errors.js';
import { parseBody } from './validate.js';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: '1kb' }));
  app.get('/app-error', () => {
    throw new AppError(409, 'EMAIL_TAKEN', 'That email is already registered');
  });
  app.get('/async-app-error', async () => {
    await Promise.resolve();
    throw new AppError(403, 'FORBIDDEN', 'Admins only');
  });
  app.get('/crash', () => {
    throw new Error('connect ECONNREFUSED db.internal:5432 password=hunter2');
  });
  app.post('/validate', (req, res) => {
    const body = parseBody(
      z.object(
        { name: z.string({ error: 'Name is required' }).min(1, 'Name must not be empty') },
        { error: 'Request body must be a JSON object' },
      ),
      req.body,
    );
    res.json(body);
  });
  app.use(notFound);
  app.use(errorHandler);

  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function call(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; contentType: string | null; body: unknown }> {
  const response = await fetch(`${baseUrl}${path}`, init);
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    body: await response.json(),
  };
}

function postRaw(body: string): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body };
}

describe('errorHandler', () => {
  it('turns an AppError into its status and { error: { code, message } }', async () => {
    const result = await call('/app-error');

    expect(result.status).toBe(409);
    expect(result.contentType).toMatch(/^application\/json/);
    expect(result.body).toEqual({
      error: { code: 'EMAIL_TAKEN', message: 'That email is already registered' },
    });
  });

  it('handles errors thrown in async handlers (Express 5 forwards them)', async () => {
    const result = await call('/async-app-error');

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: { code: 'FORBIDDEN', message: 'Admins only' } });
  });

  it('answers 500 INTERNAL for unknown errors without leaking the message or a stack', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await call('/crash');

    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
    expect(JSON.stringify(result.body)).not.toMatch(/hunter2|ECONNREFUSED|at /);
    expect(log).toHaveBeenCalled(); // still logged on the server
    log.mockRestore();
  });

  it('answers 400 VALIDATION_ERROR for a body that is not valid JSON', async () => {
    const result = await call('/validate', postRaw('{"name": '));

    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'Request body must be valid JSON' },
    });
  });

  it('answers 400 VALIDATION_ERROR for a body that is too large', async () => {
    const result = await call('/validate', postRaw(JSON.stringify({ name: 'x'.repeat(2000) })));

    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'Request body is too large' },
    });
  });
});

describe('parseBody', () => {
  it('returns the parsed data when it is valid', async () => {
    const result = await call('/validate', postRaw('{"name":"Asha","extra":1}'));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ name: 'Asha' }); // unknown keys are stripped
  });

  it.each([
    ['a missing field', '{}', 'Name is required'],
    ['a field that breaks a rule', '{"name":""}', 'Name must not be empty'],
    ['a body that is not an object', '[1,2]', 'Request body must be a JSON object'],
  ])('answers 400 with the first problem for %s', async (_label, body, message) => {
    const result = await call('/validate', postRaw(body));

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: { code: 'VALIDATION_ERROR', message } });
  });
});

describe('notFound', () => {
  it('answers unknown routes with 404 NOT_FOUND in the error shape', async () => {
    const result = await call('/api/nope');

    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });
});
