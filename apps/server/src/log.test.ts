import { describe, expect, it } from 'vitest';
import { errorLabel } from './log.js';

describe('errorLabel', () => {
  it('gives the error type and its code', () => {
    const error = Object.assign(new Error('password authentication failed'), { code: '28P01' });

    expect(errorLabel(error)).toBe('Error 28P01');
  });

  it('gives the type alone when there is no string code', () => {
    expect(errorLabel(new TypeError('x'))).toBe('TypeError');
    expect(errorLabel(Object.assign(new Error('x'), { code: 42 }))).toBe('Error');
  });

  it('never includes the message, which can name the database host or user', () => {
    const error = Object.assign(new Error('connect ECONNREFUSED db.example.com:5432 user=admin'), {
      code: 'ECONNREFUSED',
    });

    expect(errorLabel(error)).toBe('Error ECONNREFUSED');
  });

  it('labels anything that is not an Error as unknown', () => {
    expect(errorLabel('a string that could hold a secret')).toBe('unknown error');
    expect(errorLabel(undefined)).toBe('unknown error');
  });
});
