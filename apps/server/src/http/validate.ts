import type { z } from 'zod';
import { AppError } from './errors.js';

// Validates a request body (or query) with a Zod schema. On failure it throws a
// 400 VALIDATION_ERROR carrying the first problem's message, so every schema
// should give its rules human-readable messages.
export function parseBody<Schema extends z.ZodType>(
  schema: Schema,
  data: unknown,
): z.output<Schema> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const message = result.error.issues[0]?.message ?? 'Invalid request';
    throw new AppError(400, 'VALIDATION_ERROR', message);
  }
  return result.data;
}
