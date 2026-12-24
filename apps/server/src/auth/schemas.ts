// Request bodies for signup and login. Every rule has a readable message,
// because the API returns the first failing rule's message to the client.
import { z } from 'zod';
import { containsBlockedWord } from '../chat/word-list.js';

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

// Something@something.something: the shape of an email address, wherever it is in the name.
const EMAIL_IN_TEXT = /\S+@\S+\.\S+/;

// Every fan sees a name (chat, leaderboard), so it gets the chat's word list, and it may not be
// an email address: the leaderboard would publish it.
const name = z
  .string({ error: 'Name is required' })
  .trim()
  .min(1, 'Name must be 1–50 characters')
  .max(50, 'Name must be 1–50 characters')
  .refine((value) => !EMAIL_IN_TEXT.test(value), 'Name must not be an email address')
  .refine((value) => !containsBlockedWord(value), 'Name isn’t allowed');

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
