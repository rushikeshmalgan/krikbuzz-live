import { describe, expect, it } from 'vitest';
import { chatBodySchema, chatQuerySchema } from './schemas.js';

const LENGTH = 'text must be 1–280 characters';
const NOT_TEXT = 'text must be a string';
const NUL = 'text must not contain the NUL character';
const NOT_AN_OBJECT = 'Request body must be a JSON object';
const LIMIT = 'limit must be an integer from 1 to 100';

function firstProblem(result: { success: boolean; error?: { issues: { message: string }[] } }) {
  return result.success ? null : (result.error?.issues[0]?.message ?? null);
}

describe('chatBodySchema', () => {
  it('trims the text', () => {
    expect(chatBodySchema.parse({ text: '  What a shot!  \n' })).toEqual({ text: 'What a shot!' });
  });

  it('accepts 280 characters, counted after trimming', () => {
    const text = 'a'.repeat(280);

    expect(chatBodySchema.parse({ text: `  ${text}  ` })).toEqual({ text });
  });

  it('counts characters as the database does: an emoji is one, not two', () => {
    const bats = '🏏'.repeat(280); // 560 UTF-16 code units, 280 characters

    expect(chatBodySchema.safeParse({ text: bats }).success).toBe(true);
    expect(firstProblem(chatBodySchema.safeParse({ text: `${bats}🏏` }))).toBe(LENGTH);
  });

  it.each([
    [{ text: '' }, LENGTH],
    [{ text: ' \n\t ' }, LENGTH],
    [{ text: 'a'.repeat(281) }, LENGTH],
    [{}, NOT_TEXT],
    [{ text: 42 }, NOT_TEXT],
    [{ text: ['hi'] }, NOT_TEXT],
    [{ text: 'a\u0000b' }, NUL],
    ['hello', NOT_AN_OBJECT],
    [null, NOT_AN_OBJECT],
  ])('refuses %j: %s', (body, message) => {
    expect(firstProblem(chatBodySchema.safeParse(body))).toBe(message);
  });
});

describe('chatQuerySchema', () => {
  it('defaults limit to 50', () => {
    expect(chatQuerySchema.parse({})).toEqual({ limit: 50 });
  });

  it.each([
    ['1', 1],
    ['50', 50],
    ['100', 100],
    ['007', 7],
  ])('accepts limit=%s', (limit, expected) => {
    expect(chatQuerySchema.parse({ limit })).toEqual({ limit: expected });
  });

  it.each(['0', '101', '999', '1000', '-1', '1.5', '1e2', 'abc', '', ['1', '2']])(
    'refuses limit=%j',
    (limit) => {
      expect(firstProblem(chatQuerySchema.safeParse({ limit }))).toBe(LIMIT);
    },
  );
});
