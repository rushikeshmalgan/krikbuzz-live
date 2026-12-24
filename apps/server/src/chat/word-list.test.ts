import { describe, expect, it } from 'vitest';
import { containsBlockedWord } from './word-list.js';

describe('containsBlockedWord', () => {
  it.each([
    'you absolute bitch',
    'FUCK this umpire',
    'what a fucking joke', // a listed start: fuck...
    'motherfuckers',
    'b1tch', // a digit for a letter
    '$lut', // a symbol for a letter
    'retard!', // punctuation straight after the word
    '@retard',
    'fück off', // an accent
    'ｆｕｃｋ', // full-width letters
    'chutiya hai tu',
    'Bhenchod',
  ])('blocks %j', (text) => {
    expect(containsBlockedWord(text)).toBe(true);
  });

  it.each([
    'What a shot!',
    'Kohli hit him for 6, 4, 6',
    'He has a niggle in his hamstring', // starts like a slur, but it is a cricket word
    'Scunthorpe United', // contains a listed word inside another word
    'Dick and Randi are names, not insults',
    'Gandhi is a surname and Lund is a city',
    'fire retardant',
    'new balls, then the cockpit',
    'damn, that was close', // mild swearing passes
    '',
  ])('allows %j', (text) => {
    expect(containsBlockedWord(text)).toBe(false);
  });

  it('does not catch spaced-out letters: that is left to the LLM moderator (T-013)', () => {
    expect(containsBlockedWord('f u c k')).toBe(false);
  });
});
