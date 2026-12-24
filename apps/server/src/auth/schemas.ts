// Request bodies for signup and login. Every rule has a readable message,
// because the API returns the first failing rule's message to the client.
import { z } from 'zod';

const NOT_AN_OBJECT = 'Request body must be a JSON object';

// bcrypt only uses the first 72 bytes of a password; longer ones are refused
// rather than silently truncated. (Bytes, not characters: "é" is 2 bytes.)
export const MAX_PASSWORD_BYTES = 72;

const email = z
  .string({ error: 'Email is required' })
  .trim()
  .pipe(
    z.email('Email must be a valid email address').max(254, 'Email must be a valid email address'),
  );

const password = z
  .string({ error: 'Password is required' })
  .min(8, 'Password must be at least 8 characters')
  .refine(
    (value) => Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES,
    'Password must be at most 72 bytes',
  );

// The chat word list also applies to names, in routes.ts: a blocked name is 422 NAME_BLOCKED,
// not a 400 for a malformed body.
const name = z
  .string({ error: 'Name is required' })
  .trim()
  .min(1, 'Name must be 1–50 characters')
  .max(50, 'Name must be 1–50 characters');

// z.object drops unknown keys, so a "role" field in the body is ignored.
export const signupSchema = z.object({ email, password, name }, { error: NOT_AN_OBJECT });

// Login doesn't re-check the email format or password rules: a wrong value just fails to log in.
export const loginSchema = z.object(
  {
    email: z.string({ error: 'Email is required' }).trim().min(1, 'Email is required'),
    password: z
      .string({ error: 'Password is required' })
      .min(1, 'Password is required')
      .refine(
        (value) => Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES,
        'Password must be at most 72 bytes',
      ),
  },
  { error: NOT_AN_OBJECT },
);
